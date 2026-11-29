import { describe, expect, test } from 'bun:test'

import { createCloudServicesClient } from '@open-pencil/cloud/client'

import { testProviderConnection } from '@/app/ai/models/connection-test'
import { LOCAL_SERVER_URL } from '@/app/ai/models/local/server'
import { cloudModelConfig } from '@/app/ai/providers/openpencil/model'

/** Tests a Cloud model whose service answers every request with `status` and `body`. */
function testCloudModel(status: number, body: unknown) {
  const client = createCloudServicesClient({
    endpoint: 'https://ai.example.com',
    tokens: { token: async () => 'cloud-token', invalidate: () => undefined },
    fetch: async () => Response.json(body, { status })
  })
  const { config, runtime } = cloudModelConfig(client, 'test/model', 'workspace-1')
  return testProviderConnection(config, runtime)
}

describe('testProviderConnection on Cloud’s AI service', () => {
  test('reports a workspace out of credits when the service refuses for that', async () => {
    expect(await testCloudModel(402, { error: { code: 'insufficient_credits' } })).toEqual({
      ok: false,
      reason: 'cloud-credits-exhausted'
    })
  })

  test('reports an upstream’s own 402, which the service passed through, as the provider’s', async () => {
    expect(
      await testCloudModel(402, { error: { code: 402, message: 'Insufficient credits' } })
    ).toEqual({ ok: false, reason: 'insufficient-credit' })
  })
})

describe('testProviderConnection on a server on this computer', () => {
  const server = (customBaseURL: string, apiKey = '') => ({
    providerID: 'openai-compatible' as const,
    apiKey,
    modelID: '',
    customModelID: 'qwen3:8b',
    customBaseURL,
    customAPIType: 'completions' as const
  })

  test('asks for no key, and sends the one the server ignores', async () => {
    const sent: (string | null)[] = []
    const answer = Response.json({
      id: 'x',
      object: 'chat.completion',
      created: 0,
      model: 'qwen3:8b',
      choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    })
    const result = await testProviderConnection(server('http://localhost:11434/v1'), {
      fetch: async (_url, init) => {
        sent.push(new Headers(init?.headers).get('authorization'))
        return answer.clone()
      }
    })
    expect(result).toEqual({ ok: true })
    expect(sent).toEqual(['Bearer local'])
  })

  test('does not ask for a key from any server of one’s own, only from a provider that sells access', async () => {
    const answer = Response.json({
      id: 'x',
      object: 'chat.completion',
      created: 0,
      model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    })
    const remote = await testProviderConnection(server('https://llm.example.com/v1'), {
      fetch: async () => answer.clone()
    })
    expect(remote).toEqual({ ok: true })
    expect(
      await testProviderConnection({ ...server('https://api.openai.com/v1'), providerID: 'openai' })
    ).toEqual({ ok: false, reason: 'missing-api-key' })
  })

  test('says llama.cpp is missing when the app’s own server cannot start for that', async () => {
    expect(await testProviderConnection(server(LOCAL_SERVER_URL))).toEqual({
      ok: false,
      reason: 'local-server-failed'
    })
  })
})
