import * as v from 'valibot'

/** What a server says of one model, or what a trial of it showed; null where nothing could be told. */
export interface ServerModelCapabilities {
  /** Whether the model calls tools, which editing the document needs. */
  tools: boolean | null
  /** Whether the model reads images; only a server that says so is believed. */
  vision: boolean | null
}

export interface ServerProbeOptions {
  fetch: typeof fetch
  apiKey?: string
  signal?: AbortSignal
}

/** Asking a server what a model is is quick; the trial may wait for a local model to load into memory. */
const SHOW_DEADLINE_MS = 5_000
const TRIAL_DEADLINE_MS = 90_000

/** What Ollama's `POST /api/show` returns: the model's abilities, by its own words. */
const showSchema = v.object({ capabilities: v.array(v.string()) })

/** What a chat completion returns, as far as the trial reads it. */
const completionSchema = v.object({
  choices: v.array(
    v.object({
      message: v.object({ tool_calls: v.optional(v.nullable(v.array(v.unknown()))) })
    })
  )
})

/** What llama.cpp's `GET /props` says of the model it runs, as far as images go. */
const propsSchema = v.object({ modalities: v.object({ vision: v.boolean() }) })

const UNKNOWN: ServerModelCapabilities = { tools: null, vision: null }

function baseOf(baseURL: string): URL | null {
  try {
    const url = new URL(baseURL.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

function headers(apiKey: string | undefined): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
  }
}

function within(ms: number, signal: AbortSignal | undefined): AbortSignal {
  const deadline = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

/** Ollama says what a model can do. Another server has no such address, so this is then null. */
async function askOllama(
  base: URL,
  model: string,
  { fetch: request, apiKey, signal }: ServerProbeOptions
): Promise<ServerModelCapabilities | null> {
  try {
    const response = await request(`${base.origin}/api/show`, {
      method: 'POST',
      headers: headers(apiKey),
      body: JSON.stringify({ model }),
      signal: within(SHOW_DEADLINE_MS, signal)
    })
    if (!response.ok) return null
    const { capabilities } = v.parse(showSchema, await response.json())
    return { tools: capabilities.includes('tools'), vision: capabilities.includes('vision') }
  } catch {
    return null
  }
}

/** llama.cpp says whether the model it runs reads images; a server without that address says nothing. */
async function askProps(
  base: URL,
  { fetch: request, apiKey, signal }: ServerProbeOptions
): Promise<boolean | null> {
  try {
    const response = await request(`${base.origin}/props`, {
      headers: headers(apiKey),
      signal: within(SHOW_DEADLINE_MS, signal)
    })
    if (!response.ok) return null
    return v.parse(propsSchema, await response.json()).modalities.vision
  } catch {
    return null
  }
}

/** A small solid-color picture, big enough for a vision model to take in, for the image trial. */
const TRIAL_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAABC0lEQVR4nO3OMQ0AIAAEsfdvGhyw9gaSCujO9j34QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UHcBWwZ3g5gacwjAAAAAElFTkSuQmCC'

/**
 * One request with a picture in it, for a server that has no `/props` (MLX, vLLM): a model that
 * reads images takes it, and a text-only one refuses it by naming the content. Any other failure
 * tells nothing about images.
 */
async function tryImage(
  base: URL,
  model: string,
  { fetch: request, apiKey, signal }: ServerProbeOptions
): Promise<boolean | null> {
  const path = base.pathname.replace(/\/+$/, '')
  try {
    const response = await request(`${base.origin}${path}/chat/completions`, {
      method: 'POST',
      headers: headers(apiKey),
      signal: within(TRIAL_DEADLINE_MS, signal),
      body: JSON.stringify({
        model,
        stream: false,
        max_tokens: 1,
        temperature: 0,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Describe the picture.' },
              { type: 'image_url', image_url: { url: TRIAL_IMAGE } }
            ]
          }
        ]
      })
    })
    if (response.ok) return true
    const text = (await response.text().catch(() => '')).toLowerCase()
    return text.includes('image') || text.includes('content type') ? false : null
  } catch {
    return null
  }
}

/** One request that gives the model a tool and asks for it, to see whether it answers with a call. */
async function tryTool(
  base: URL,
  model: string,
  { fetch: request, apiKey, signal }: ServerProbeOptions
): Promise<ServerModelCapabilities> {
  const path = base.pathname.replace(/\/+$/, '')
  let response: Response
  try {
    response = await request(`${base.origin}${path}/chat/completions`, {
      method: 'POST',
      headers: headers(apiKey),
      signal: within(TRIAL_DEADLINE_MS, signal),
      body: JSON.stringify({
        model,
        stream: false,
        max_tokens: 128,
        temperature: 0,
        messages: [
          {
            role: 'user',
            content: 'What time is it right now? You must find out by calling the tool.'
          }
        ],
        tool_choice: 'auto',
        tools: [
          {
            type: 'function',
            function: {
              name: 'get_time',
              description: 'Returns the current time. Call it for any question about the time.',
              parameters: { type: 'object', properties: {} }
            }
          }
        ]
      })
    })
  } catch {
    return UNKNOWN
  }
  if (!response.ok) {
    // A server that refuses tools for this model says so; any other refusal tells nothing of tools.
    const text = (await response.text().catch(() => '')).toLowerCase()
    return response.status === 400 && text.includes('tool')
      ? { tools: false, vision: null }
      : UNKNOWN
  }
  const parsed = v.safeParse(completionSchema, await response.json().catch(() => null))
  if (!parsed.success) return UNKNOWN
  const calls = parsed.output.choices[0]?.message.tool_calls
  return { tools: Boolean(calls?.length), vision: null }
}

/**
 * What a model on an OpenAI-compatible server can do. Ollama is asked outright; any other server
 * (MLX, LM Studio, vLLM, llama.cpp) gets a trial: a tool and a question only the tool answers.
 * Never throws: what could not be told comes back null, and the person's own choice stands.
 */
export async function probeServerModel(
  baseURL: string,
  model: string,
  options: ServerProbeOptions
): Promise<ServerModelCapabilities> {
  const base = baseOf(baseURL)
  if (!base || !model.trim()) return UNKNOWN
  const asked = await askOllama(base, model, options)
  if (asked) return asked
  const tried = await tryTool(base, model, options)
  if (tried.vision !== null) return tried
  // The trial shows tools only. llama.cpp says whether the model reads images; a server that does
  // not is sent a picture to see.
  const props = await askProps(base, options)
  // A server that did not answer the first trial is not asked a second one.
  if (props !== null || tried.tools === null) return { ...tried, vision: props }
  return { ...tried, vision: await tryImage(base, model, options) }
}
