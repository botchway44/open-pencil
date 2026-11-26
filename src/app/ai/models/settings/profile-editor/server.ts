import { tryOnScopeDispose } from '@vueuse/core'
import { computed, ref, watch } from 'vue'

import type { ModelOption } from '@open-pencil/core/constants'

import type { AIModelProfileDraft } from '@/app/ai/models'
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
    listServerModels(baseURL, {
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
    } catch {
      if (mine === reading) state.value = 'failed'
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

  return { models, state, retry: read }
}
