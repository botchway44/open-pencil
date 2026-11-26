import { describe, expect, test } from 'bun:test'

import { asDouble } from '@open-pencil/test-support/doubles'

import { listServerModels, serverModelsURL } from '@/app/ai/models/server/list'

type Handler = (url: string, init?: RequestInit) => Promise<Response>
const fetcher = (handler: Handler) => asDouble<typeof fetch>(handler)

function respond(body: unknown, status = 200): typeof fetch {
  return fetcher(() => Promise.resolve(Response.json(body, { status })))
}

describe('serverModelsURL', () => {
  test('is the server’s /models, whatever the base URL ends in', () => {
    expect(serverModelsURL('http://localhost:11434/v1')).toBe('http://localhost:11434/v1/models')
    expect(serverModelsURL('http://localhost:11434/v1/')).toBe('http://localhost:11434/v1/models')
    expect(serverModelsURL('  https://llm.example.com/api//  ')).toBe(
      'https://llm.example.com/api/models'
    )
  })

  test('is null for anything that is not an http or https address', () => {
    for (const bad of [
      '',
      'localhost:11434',
      'ftp://host/v1',
      'file:///etc/passwd',
      ['javascript', '1'].join(':'),
      'not a url'
    ]) {
      expect(serverModelsURL(bad)).toBeNull()
    }
  })
})

describe('listServerModels', () => {
  test('reads the models an OpenAI-compatible server lists, as Ollama and LM Studio answer', async () => {
    const models = await listServerModels('http://localhost:11434/v1', {
      fetch: respond({
        object: 'list',
        data: [
          { id: 'qwen3:8b', object: 'model', created: 1, owned_by: 'library' },
          { id: 'gemma3:27b', object: 'model', created: 2, owned_by: 'library' }
        ]
      })
    })
    expect(models.map((model) => model.id)).toEqual(['gemma3:27b', 'qwen3:8b'])
    expect(models[0]).toEqual({ id: 'gemma3:27b', name: 'gemma3:27b' })
  })

  test('claims nothing about what a model can do: the server does not say', async () => {
    const [model] = await listServerModels('http://localhost:1234/v1', {
      fetch: respond({ data: [{ id: 'some-model' }] })
    })
    expect(model?.capabilities).toBeUndefined()
    expect(model?.contextWindow).toBeUndefined()
  })

  test('lists each model once, in order, and keeps a long list short', async () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ id: `m${String(i).padStart(3, '0')}` }))
    const models = await listServerModels('http://h/v1', {
      fetch: respond({ data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }, { id: '' }, ...many] })
    })
    expect(models.slice(0, 2).map((model) => model.id)).toEqual(['a', 'b'])
    expect(models).toHaveLength(200)
  })

  test('sends the key only when there is one, and never to another address', async () => {
    const seen: Array<{ url: string; auth: string | null }> = []
    const spy = fetcher((url, init) => {
      seen.push({ url, auth: new Headers(init?.headers).get('authorization') })
      return Promise.resolve(Response.json({ data: [] }))
    })
    await listServerModels('http://h/v1', { fetch: spy })
    await listServerModels('http://h/v1', { fetch: spy, apiKey: 'sk-test' })
    expect(seen).toEqual([
      { url: 'http://h/v1/models', auth: null },
      { url: 'http://h/v1/models', auth: 'Bearer sk-test' }
    ])
  })

  test('fails, so the person is told, when the server cannot be read', async () => {
    await expect(listServerModels('nonsense', { fetch: respond({ data: [] }) })).rejects.toThrow()
    await expect(listServerModels('http://h/v1', { fetch: respond({}, 404) })).rejects.toThrow()
    await expect(
      listServerModels('http://h/v1', { fetch: respond({ data: 'no' }) })
    ).rejects.toThrow()
    await expect(
      listServerModels('http://h/v1', {
        fetch: fetcher(() => Promise.reject(new TypeError('Failed to fetch')))
      })
    ).rejects.toThrow()
  })

  test('stops when asked to', async () => {
    const controller = new AbortController()
    controller.abort()
    const slow = fetcher((_url, init) =>
      init?.signal?.aborted
        ? Promise.reject(new DOMException('aborted', 'AbortError'))
        : Promise.resolve(Response.json({ data: [] }))
    )
    await expect(
      listServerModels('http://h/v1', { fetch: slow, signal: controller.signal })
    ).rejects.toThrow()
  })
})
