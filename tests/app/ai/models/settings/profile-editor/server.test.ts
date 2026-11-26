import { afterEach, describe, expect, test } from 'bun:test'

import { effectScope, nextTick, reactive, type EffectScope } from 'vue'

import type { ModelOption } from '@open-pencil/core/constants'
import { createDeferred, type Deferred } from '@open-pencil/std/async'

import type { AIModelProfileDraft } from '@/app/ai/models'
import {
  useServerModelSelection,
  type ServerModelSource
} from '@/app/ai/models/settings/profile-editor/server'
import { createModelProfileDraft } from '@/app/ai/models/store'

const OLLAMA = 'http://localhost:11434/v1'
const models: ModelOption[] = [
  { id: 'gemma3:27b', name: 'gemma3:27b' },
  { id: 'qwen3:8b', name: 'qwen3:8b' }
]

/** A server that answers when the test says so, and the addresses it was asked at. */
function server() {
  const answers: Deferred<ModelOption[]>[] = []
  const asked: string[] = []
  const source: ServerModelSource = {
    list: (baseURL) => {
      asked.push(baseURL)
      const next = createDeferred<ModelOption[]>()
      answers.push(next)
      return next.promise
    }
  }
  return { source, answers, asked }
}

const scopes: EffectScope[] = []
afterEach(() => {
  for (const scope of scopes.splice(0)) scope.stop()
})

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })
const settle = () => wait(15)

function selectionFor(
  fields: Partial<AIModelProfileDraft>,
  source: ServerModelSource,
  debounceMs = 0
) {
  const draft = reactive({ ...createModelProfileDraft(), ...fields })
  const scope = effectScope()
  scopes.push(scope)
  const selection = scope.run(() => useServerModelSelection(draft, source, debounceMs))
  if (!selection) throw new Error('no selection')
  return { draft, selection }
}

describe('useServerModelSelection', () => {
  test('reads the models of an OpenAI-compatible server once its address is in', async () => {
    const { source, answers, asked } = server()
    const { selection } = selectionFor(
      { providerID: 'openai-compatible', customBaseURL: OLLAMA },
      source
    )
    await settle()
    expect(asked).toEqual([OLLAMA])
    expect(selection.state.value).toBe('loading')
    answers[0]?.resolve(models)
    await settle()
    expect(selection.state.value).toBe('ready')
    expect(selection.models.value.map((model) => model.id)).toEqual(['gemma3:27b', 'qwen3:8b'])
  })

  test('asks no server for any other provider', async () => {
    const { source, asked } = server()
    const { selection } = selectionFor({ providerID: 'openrouter', customBaseURL: OLLAMA }, source)
    await settle()
    expect(asked).toEqual([])
    expect(selection.state.value).toBe('idle')
  })

  test('asks nothing while there is no address, or it is not one', async () => {
    const { source, asked } = server()
    const { draft, selection } = selectionFor({ providerID: 'openai-compatible' }, source)
    await settle()
    draft.customBaseURL = 'localhost:11434'
    await settle()
    expect(asked).toEqual([])
    expect(selection.state.value).toBe('idle')
  })

  test('reads again at a new address, and drops an answer that arrives for the old one', async () => {
    const { source, answers, asked } = server()
    const { draft, selection } = selectionFor(
      { providerID: 'openai-compatible', customBaseURL: OLLAMA },
      source
    )
    await settle()
    draft.customBaseURL = 'http://localhost:1234/v1'
    await settle()
    expect(asked).toEqual([OLLAMA, 'http://localhost:1234/v1'])
    answers[1]?.resolve([{ id: 'lm-model', name: 'lm-model' }])
    await settle()
    answers[0]?.resolve(models)
    await settle()
    expect(selection.models.value.map((model) => model.id)).toEqual(['lm-model'])
  })

  test('typing an address asks once, for the address typed', async () => {
    const { source, asked } = server()
    const { draft } = selectionFor({ providerID: 'openai-compatible' }, source, 30)
    for (const typed of ['http://l', 'http://localhost', OLLAMA]) {
      draft.customBaseURL = typed
      await nextTick()
    }
    await wait(80)
    expect(asked).toEqual([OLLAMA])
  })

  test('says so when the server cannot be read, leaves no models, and can try again', async () => {
    const { source, answers, asked } = server()
    const { selection } = selectionFor(
      { providerID: 'openai-compatible', customBaseURL: OLLAMA },
      source
    )
    await settle()
    answers[0]?.reject(new TypeError('Failed to fetch'))
    await settle()
    expect(selection.state.value).toBe('failed')
    expect(selection.models.value).toEqual([])
    void selection.retry()
    await settle()
    expect(asked).toEqual([OLLAMA, OLLAMA])
    expect(selection.state.value).toBe('loading')
    answers[1]?.resolve(models)
    await settle()
    expect(selection.state.value).toBe('ready')
  })

  test('forgets the models once the provider is another', async () => {
    const { source, answers } = server()
    const { draft, selection } = selectionFor(
      { providerID: 'openai-compatible', customBaseURL: OLLAMA },
      source
    )
    await settle()
    answers[0]?.resolve(models)
    await settle()
    draft.providerID = 'openrouter'
    await settle()
    expect(selection.models.value).toEqual([])
    expect(selection.state.value).toBe('idle')
  })

  test('stops reading when the editor closes', async () => {
    const { source, asked } = server()
    const draft = reactive({
      ...createModelProfileDraft(),
      providerID: 'openai-compatible' as const,
      customBaseURL: OLLAMA
    })
    const scope = effectScope()
    scope.run(() => useServerModelSelection(draft, source, 30))
    scope.stop()
    await wait(80)
    expect(asked).toEqual([])
  })
})
