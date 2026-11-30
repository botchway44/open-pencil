import { describe, expect, test } from 'bun:test'

import { asDouble } from '@open-pencil/test-support/doubles'

import { probeServerModel } from '@/app/ai/models/server/capabilities'

type Call = { url: string; body: string }
/** A server answering each address as given (a missing one is not found), and every call made to it. */
function server(answers: Record<string, (body: string) => Response>) {
  const calls: Call[] = []
  const request = asDouble<typeof fetch>((url: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? init.body : ''
    calls.push({ url, body })
    const path = new URL(url).pathname
    // A text-only server turns a picture away, whatever else it answers.
    if (body.includes('image_url') && !answers['image']) {
      return Promise.resolve(new Response('Only text content type is supported.', { status: 404 }))
    }
    return Promise.resolve(answers[path]?.(body) ?? new Response('not found', { status: 404 }))
  })
  return { request, calls }
}

const OLLAMA = 'http://localhost:11434/v1'
const completion = (message: object) => Response.json({ choices: [{ message }] })

describe('probeServerModel', () => {
  test('believes Ollama’s own account of the model', async () => {
    const { request, calls } = server({
      '/api/show': () => Response.json({ capabilities: ['completion', 'tools', 'vision'] })
    })
    expect(await probeServerModel(OLLAMA, 'qwen3:8b', { fetch: request })).toEqual({
      tools: true,
      vision: true
    })
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({ model: 'qwen3:8b' })
  })

  test('says a model without tools has none, without running it', async () => {
    const { request, calls } = server({
      '/api/show': () => Response.json({ capabilities: ['completion'] })
    })
    expect(await probeServerModel(OLLAMA, 'gemma:2b', { fetch: request })).toEqual({
      tools: false,
      vision: false
    })
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual(['/api/show'])
  })

  test('on another server, a model that answers with a tool call has tools', async () => {
    const { request, calls } = server({
      '/v1/chat/completions': () => completion({ tool_calls: [{ id: '1', type: 'function' }] })
    })
    expect(await probeServerModel('http://localhost:8080/v1', 'mlx-m', { fetch: request })).toEqual(
      { tools: true, vision: false }
    )
    const sent = JSON.parse(
      calls.find((call) => call.url.endsWith('/chat/completions'))?.body ?? '{}'
    )
    expect(sent.model).toBe('mlx-m')
    expect(sent.tools).toHaveLength(1)
  })

  test('llama.cpp says whether the model it runs reads images', async () => {
    const { request } = server({
      '/v1/chat/completions': () => completion({ content: 'I cannot.' }),
      '/props': () => Response.json({ modalities: { vision: true, audio: false } })
    })
    expect(
      await probeServerModel('http://127.0.0.1:8421/v1', 'qwenvl', { fetch: request })
    ).toEqual({ tools: false, vision: true })
  })

  test('a model that answers in words alone has no tools', async () => {
    const { request } = server({
      '/v1/chat/completions': () => completion({ content: 'It is noon.' })
    })
    expect(await probeServerModel('http://localhost:8080/v1', 'm', { fetch: request })).toEqual({
      tools: false,
      vision: false
    })
  })

  test('a server that refuses tools for the model says it has none', async () => {
    const { request } = server({
      '/v1/chat/completions': () =>
        new Response('registry.ollama.ai/x does not support tools', { status: 400 })
    })
    expect(await probeServerModel('http://localhost:1234/v1', 'm', { fetch: request })).toEqual({
      tools: false,
      vision: false
    })
  })

  test('tells nothing when the server is down, refuses otherwise, or answers oddly', async () => {
    const down = asDouble<typeof fetch>(() => Promise.reject(new Error('refused')))
    const unknown = { tools: null, vision: null }
    expect(await probeServerModel(OLLAMA, 'm', { fetch: down })).toEqual(unknown)
    const unauthorized = server({
      '/v1/chat/completions': () => new Response('no key', { status: 401 })
    })
    expect(await probeServerModel(OLLAMA, 'm', { fetch: unauthorized.request })).toEqual(unknown)
    const odd = server({ '/v1/chat/completions': () => Response.json({ hello: 1 }) })
    expect(await probeServerModel(OLLAMA, 'm', { fetch: odd.request })).toEqual(unknown)
  })

  test('asks nothing for a bad address or an empty model', async () => {
    const { request, calls } = server({})
    const unknown = { tools: null, vision: null }
    expect(await probeServerModel('not a url', 'm', { fetch: request })).toEqual(unknown)
    expect(await probeServerModel(OLLAMA, '  ', { fetch: request })).toEqual(unknown)
    expect(calls).toHaveLength(0)
  })

  test('sends the key as a bearer token', async () => {
    const seen: (string | null)[] = []
    const request = asDouble<typeof fetch>((_url: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('authorization'))
      return Promise.resolve(Response.json({ capabilities: ['tools'] }))
    })
    await probeServerModel(OLLAMA, 'm', { fetch: request, apiKey: 'k' })
    expect(seen).toEqual(['Bearer k'])
  })

  test('a server with no props that takes a picture reads images; one that refuses it does not', async () => {
    const takes = server({
      image: () => new Response(''),
      '/v1/chat/completions': (body) =>
        body.includes('image_url')
          ? completion({ content: 'Red' })
          : completion({ content: '', tool_calls: [{ function: { name: 'get_time' } }] })
    })
    expect(
      await probeServerModel('http://127.0.0.1:8421/v1', 'vlm', { fetch: takes.request })
    ).toEqual({ tools: true, vision: true })
    const refuses = server({
      '/v1/chat/completions': () =>
        completion({ content: '', tool_calls: [{ function: { name: 'get_time' } }] })
    })
    expect(
      await probeServerModel('http://127.0.0.1:8421/v1', 'lm', { fetch: refuses.request })
    ).toEqual({ tools: true, vision: false })
  })

  test('a failure that does not name images says nothing of them', async () => {
    const down = server({
      image: () => new Response(''),
      '/v1/chat/completions': (body) =>
        body.includes('image_url')
          ? new Response('overloaded', { status: 503 })
          : completion({ content: 'noon' })
    })
    expect(
      await probeServerModel('http://127.0.0.1:8421/v1', 'm', { fetch: down.request })
    ).toEqual({ tools: false, vision: null })
  })
})

