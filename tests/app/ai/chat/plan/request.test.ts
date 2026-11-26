import { describe, expect, test } from 'bun:test'

import { asDouble } from '@open-pencil/test-support/doubles'

import { appendPlan, stripModelNotes } from '@/app/ai/chat/context'
import { NO_PLAN, requestPlan, type PlanDependencies } from '@/app/ai/chat/plan/request'
import type { AIModelRuntime } from '@/app/ai/models/runtime'

const runtime = asDouble<AIModelRuntime>({ kind: 'direct', role: {}, model: {} })

function deps(overrides: Partial<PlanDependencies> = {}): PlanDependencies & { asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    plan: () => Promise.resolve(runtime),
    render: (_id, variables) =>
      Promise.resolve(`REQUEST=${variables.request}\nDOC=${variables.document}`),
    ask: ((_runtime: unknown, question: { text: string }) => {
      asked.push(question.text)
      return Promise.resolve('1. Select the cards\n2. Set height to 320')
    }) as PlanDependencies['ask'],
    ...overrides
  }
}

describe('requestPlan', () => {
  test('asks the planning model with the request and the document, and returns its plan', async () => {
    const d = deps()
    const plan = await requestPlan({ request: 'Align the cards', document: 'Page: Pricing' }, d)
    expect(plan).toBe('1. Select the cards\n2. Set height to 320')
    expect(d.asked).toEqual(['REQUEST=Align the cards\nDOC=Page: Pricing'])
  })

  test('plans nothing when no planning model is assigned, and never asks', async () => {
    const d = deps({ plan: () => Promise.resolve(null) })
    expect(await requestPlan({ request: 'x', document: 'y' }, d)).toBeNull()
    expect(d.asked).toEqual([])
  })

  test('a request the planner calls simple gets no plan', async () => {
    const d = deps({ ask: (() => Promise.resolve(`  ${NO_PLAN}\n`)) as PlanDependencies['ask'] })
    expect(await requestPlan({ request: 'make it blue', document: 'y' }, d)).toBeNull()
  })

  test('an empty answer gets no plan', async () => {
    const d = deps({ ask: (() => Promise.resolve('   ')) as PlanDependencies['ask'] })
    expect(await requestPlan({ request: 'x', document: 'y' }, d)).toBeNull()
  })

  test('a planner that fails never fails the chat: no plan, and the message goes on', async () => {
    const d = deps({
      ask: (() => Promise.reject(new Error('Ollama is not running'))) as PlanDependencies['ask']
    })
    expect(await requestPlan({ request: 'x', document: 'y' }, d)).toBeNull()
  })

  test('a prompt that cannot be filled gets no plan either', async () => {
    const d = deps({ render: () => Promise.reject(new Error('bad template')) })
    expect(await requestPlan({ request: 'x', document: 'y' }, d)).toBeNull()
  })

  test('a model that cannot be asked a question (Pi) is left out', async () => {
    const harness = asDouble<AIModelRuntime>({ kind: 'harness', role: {}, model: '' })
    const d = deps({ plan: () => Promise.resolve(harness) })
    expect(await requestPlan({ request: 'x', document: 'y' }, d)).toBeNull()
    expect(d.asked).toEqual([])
  })

  test('a stopped request gets no plan, so Stop is not held up by planning', async () => {
    const controller = new AbortController()
    controller.abort()
    const d = deps()
    expect(
      await requestPlan({ request: 'x', document: 'y', signal: controller.signal }, d)
    ).toBeNull()
  })
})

describe('the plan note', () => {
  test('is added after what the person wrote, and the transcript never shows it', () => {
    const text = appendPlan('Align the cards', '1. Select\n2. Align')
    expect(text.startsWith('Align the cards')).toBe(true)
    expect(text).toContain('1. Select\n2. Align')
    expect(stripModelNotes(text)).toBe('Align the cards')
  })

  test('is not added when there is no plan', () => {
    expect(appendPlan('Align the cards', null)).toBe('Align the cards')
  })

  test('comes off together with the other notes', () => {
    const noted = appendPlan('Do it', '1. Go')
    expect(
      stripModelNotes(`${noted}\n\n[Skill the user ran — follow its instructions]\n<skill/>`)
    ).toBe('Do it')
  })
})
