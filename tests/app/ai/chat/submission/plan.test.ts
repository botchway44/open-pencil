import { describe, expect, test } from 'bun:test'

import type { Chat } from '@ai-sdk/vue'
import type { UIMessage } from 'ai'
import { ref, shallowRef } from 'vue'

import { asDouble } from '@open-pencil/test-support/doubles'

import { stripModelNotes } from '@/app/ai/chat/context'
import { useChatSubmission } from '@/app/ai/chat/submission/use'
import type { EditorStore } from '@/app/editor/active-store'

const messages = ref({
  openSettings: '',
  requestFailed: '',
  visionUnavailable: '',
  cloudUnavailable: '',
  runSetup: '',
  agentSetup: {
    'companion-missing': '',
    'companion-outdated': '',
    'mcp-outdated': '',
    'pi-sign-in': '',
    'pi-model': ''
  }
})

const request = {
  modelText: 'Align the cards',
  displayText: 'Align the cards',
  images: [],
  nodes: []
}

function setup(plan?: (text: string, signal: AbortSignal) => Promise<string | null>) {
  const sent: string[] = []
  const target = asDouble<Chat<UIMessage>>({
    messages: [],
    status: 'ready',
    sendMessage: async (arg: { text: string }) => {
      sent.push(arg.text)
    }
  })
  const chat = useChatSubmission({
    chat: shallowRef<Chat<UIMessage> | null>(null),
    ensureChat: async () => target,
    clearFailure: () => undefined,
    getEditor: () => ({}) as EditorStore,
    messages,
    reportError: () => undefined,
    openModelSettings: () => undefined,
    openSetup: () => undefined,
    plan
  })
  return { chat, sent }
}

describe('a message with a planning model', () => {
  test('goes to the chat with the plan after it, and the transcript text is what was written', async () => {
    const { chat, sent } = setup(async () => '1. Select the cards\n2. Make them 320 tall')
    expect(await chat.submit(request)).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('1. Select the cards\n2. Make them 320 tall')
    expect(sent[0]?.startsWith('Align the cards')).toBe(true)
    expect(stripModelNotes(sent[0] ?? '')).toBe('Align the cards')
  })

  test('the planner is given what the person wrote', async () => {
    let asked = ''
    const { chat } = setup(async (text) => {
      asked = text
      return null
    })
    await chat.submit(request)
    expect(asked).toBe('Align the cards')
  })

  test('with no plan, the message is sent exactly as it was before there was a planner', async () => {
    const { chat, sent } = setup(async () => null)
    await chat.submit(request)
    expect(sent).toEqual(['Align the cards'])
  })

  test('without a planning model nothing changes', async () => {
    const { chat, sent } = setup()
    await chat.submit(request)
    expect(sent).toEqual(['Align the cards'])
  })

  test('a planner that throws never fails the message', async () => {
    const { chat, sent } = setup(async () => {
      throw new Error('Ollama is not running')
    })
    expect(await chat.submit(request)).toBe(true)
    expect(sent).toEqual(['Align the cards'])
  })

  test('cancelling while it plans stops the planner and sends nothing', async () => {
    const planning = Promise.withResolvers<string | null>()
    let signal: AbortSignal | undefined
    const { chat, sent } = setup((_text, given) => {
      signal = given
      return planning.promise
    })
    const submitted = chat.submit(request)
    await Promise.resolve()
    await Promise.resolve()
    chat.cancel()
    expect(signal?.aborted).toBe(true)
    planning.resolve('1. Too late')
    expect(await submitted).toBe(false)
    expect(sent).toEqual([])
  })

  test('shows the message as sending while the plan is written', async () => {
    const planning = Promise.withResolvers<string | null>()
    const { chat } = setup(() => planning.promise)
    const submitted = chat.submit(request)
    await Promise.resolve()
    await Promise.resolve()
    expect(chat.sending.value).toEqual(request)
    planning.resolve(null)
    await submitted
    expect(chat.sending.value).toBeNull()
  })
})
