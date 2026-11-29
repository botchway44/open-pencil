import { tryOnScopeDispose } from '@vueuse/core'
import { computed, ref, watch } from 'vue'

import type { ModelOption } from '@open-pencil/core/constants'

import type { AIModelCapability, AIModelProfileDraft } from '@/app/ai/models'
import { profileModelID } from '@/app/ai/models/language-model'
import {
  localModelOptions,
  LocalServerError,
  isLocalServerURL,
  startLocalServer,
  type LocalServerFailure
} from '@/app/ai/models/local/server'
import { probeServerModel, type ServerModelCapabilities } from '@/app/ai/models/server/capabilities'
import { listServerModels, serverModelsURL } from '@/app/ai/models/server/list'
import { isTauri } from '@/app/tauri/env'
import { tauriFetch } from '@/app/tauri/http'

/** Where reading a server's models stands while a draft points at one: not started, or loading, read, or failed. */
export type ServerModelState = 'idle' | 'loading' | 'ready' | 'failed'

/** Where the models a server offers come from, which tests replace. */
export interface ServerModelSource {
  list: (baseURL: string, signal: AbortSignal) => Promise<ModelOption[]>
}

/** The desktop app reads through its own fetch, which a local server's missing CORS headers do not stop. */
export const NETWORK_SERVER_MODELS: ServerModelSource = {
  list: (baseURL, signal) =>
    // The desktop app's own server is not running yet: its models are the files in the shared folder.
    isLocalServerURL(baseURL)
      ? localModelOptions()
      : listServerModels(baseURL, {
          fetch: isTauri() ? tauriFetch : globalThis.fetch.bind(globalThis),
          signal
        })
}

/** How long the address must stay as typed before the server is asked: it is typed a letter at a time. */
const TYPING_PAUSE_MS = 400

/**
 * The models an OpenAI-compatible server offers (Ollama, LM Studio, vLLM, llama.cpp) while a draft
 * points at one, so a model installed on it is picked, not typed. Reading fails quietly: the draft
 * keeps the model it names, and the person can retry or type a model ID. An answer belongs to the
 * address that asked for it, so a later change or close drops it.
 */
export function useServerModelSelection(
  draft: AIModelProfileDraft,
  source: ServerModelSource = NETWORK_SERVER_MODELS,
  pauseMs = TYPING_PAUSE_MS
) {
  const models = ref<ModelOption[]>([])
  const state = ref<ServerModelState>('idle')
  /** Why the desktop app's own server's models could not be read, when that is the server asked. */
  const failure = ref<LocalServerFailure | null>(null)
  /** The server to ask, or null when the draft is another provider or has no address yet. */
  const address = computed(() =>
    draft.providerID === 'openai-compatible' && serverModelsURL(draft.customBaseURL)
      ? draft.customBaseURL.trim()
      : null
  )
  let reading = 0
  let request: AbortController | null = null
  let pause: ReturnType<typeof setTimeout> | undefined

  async function read(): Promise<void> {
    const mine = ++reading
    request?.abort()
    models.value = []
    failure.value = null
    const url = address.value
    if (!url) {
      state.value = 'idle'
      return
    }
    state.value = 'loading'
    const controller = (request = new AbortController())
    try {
      const listed = await source.list(url, controller.signal)
      if (mine !== reading) return
      models.value = listed
      state.value = 'ready'
    } catch (error) {
      if (mine !== reading) return
      failure.value = error instanceof LocalServerError ? error.reason : null
      state.value = 'failed'
    }
  }

  watch(
    address,
    (next) => {
      clearTimeout(pause)
      if (next === null) void read()
      else pause = setTimeout(() => void read(), pauseMs)
    },
    { immediate: true }
  )
  tryOnScopeDispose(() => {
    reading++
    request?.abort()
    clearTimeout(pause)
  })

  return { models, state, failure, retry: read }
}

/** Where finding out what the chosen model can do stands: nothing to check, checking, or what was found. */
export type ServerToolCheck = 'idle' | 'checking' | 'supported' | 'unsupported' | 'unknown'

/** Where what a server's model can do comes from, which tests replace. */
export interface ServerCapabilitySource {
  probe: (baseURL: string, model: string, signal: AbortSignal) => Promise<ServerModelCapabilities>
}

export const NETWORK_SERVER_CAPABILITIES: ServerCapabilitySource = {
  probe: async (baseURL, model, signal) => {
    // The desktop app's own server is started on the model first, which also loads it into memory.
    if (isLocalServerURL(baseURL)) await startLocalServer(model)
    return probeServerModel(baseURL, model, {
      fetch: isTauri() ? tauriFetch : globalThis.fetch.bind(globalThis),
      signal
    })
  }
}

function toolCheckOf(tools: boolean | null): ServerToolCheck {
  if (tools === null) return 'unknown'
  return tools ? 'supported' : 'unsupported'
}

/**
 * Finds out, for the model a draft names on a server, whether it calls tools, and sets the draft's
 * capabilities to what was found: a model that cannot call tools cannot edit the document, so its
 * Tools switch goes off and the Design agent will not take it. A check that could not tell leaves
 * the person's switches as they were. A later change of model or address drops an earlier check.
 */
export function useServerToolCheck(
  draft: AIModelProfileDraft,
  source: ServerCapabilitySource = NETWORK_SERVER_CAPABILITIES,
  pauseMs = TYPING_PAUSE_MS
) {
  const state = ref<ServerToolCheck>('idle')
  const target = computed(() => {
    const model = profileModelID(draft)
    const base = draft.providerID === 'openai-compatible' ? draft.customBaseURL.trim() : ''
    return base && model && serverModelsURL(base) ? { base, model } : null
  })
  let checking = 0
  let request: AbortController | null = null
  let pause: ReturnType<typeof setTimeout> | undefined

  function apply(found: ServerModelCapabilities): void {
    const next = new Set<AIModelCapability>(draft.capabilities)
    const set = (capability: AIModelCapability, has: boolean | null): void => {
      if (has === null) return
      if (has) next.add(capability)
      else next.delete(capability)
    }
    set('tools', found.tools)
    set('vision', found.vision)
    draft.capabilities = [...next]
  }

  async function check(): Promise<void> {
    const mine = ++checking
    request?.abort()
    const now = target.value
    if (!now) {
      state.value = 'idle'
      return
    }
    state.value = 'checking'
    const controller = (request = new AbortController())
    try {
      const found = await source.probe(now.base, now.model, controller.signal)
      if (mine !== checking) return
      state.value = toolCheckOf(found.tools)
      apply(found)
    } catch {
      if (mine === checking) state.value = 'unknown'
    }
  }

  watch(
    target,
    () => {
      clearTimeout(pause)
      pause = setTimeout(() => void check(), pauseMs)
    },
    { immediate: true }
  )
  tryOnScopeDispose(() => {
    checking++
    request?.abort()
    clearTimeout(pause)
  })

  return { state, retry: check }
}
