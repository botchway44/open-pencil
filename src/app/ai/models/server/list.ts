import { compact, uniq } from 'es-toolkit'
import * as v from 'valibot'

import type { ModelOption } from '@open-pencil/core/constants'

/** A server answers within this, or it is not there: a local one answers at once. */
const LIST_DEADLINE_MS = 5_000
/** A server with hundreds of models shows the first of them; the rest can be typed. */
const MAX_LISTED_MODELS = 200

/** What `GET /models` returns on an OpenAI-compatible server: Ollama, LM Studio, vLLM, llama.cpp. */
const modelListSchema = v.object({ data: v.array(v.object({ id: v.string() })) })

/** The address of a server's model list, or null when the base URL is no http or https address. */
export function serverModelsURL(baseURL: string): string | null {
  try {
    const url = new URL(baseURL.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}/models`
  } catch {
    return null
  }
}

export interface ServerModelListOptions {
  fetch: typeof fetch
  /** Sent as a bearer token when there is one; many local servers take none. */
  apiKey?: string
  signal?: AbortSignal
}

/**
 * The models an OpenAI-compatible server offers, by name. A server says nothing of what each can
 * do, so the options carry no capabilities and the person's own choice stands. Fails, for the
 * caller to say so, when the address is no server's, it does not answer, or answers otherwise.
 */
export async function listServerModels(
  baseURL: string,
  { fetch: request, apiKey, signal }: ServerModelListOptions
): Promise<ModelOption[]> {
  const url = serverModelsURL(baseURL)
  if (!url) throw new Error('The base URL is not an http or https address')
  const deadline = AbortSignal.timeout(LIST_DEADLINE_MS)
  const response = await request(url, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline
  })
  if (!response.ok) throw new Error(`The server answered ${response.status}`)
  const { data } = v.parse(modelListSchema, await response.json())
  const ids = uniq(compact(data.map((model) => model.id))).toSorted()
  return ids.slice(0, MAX_LISTED_MODELS).map((id) => ({ id, name: id }))
}
