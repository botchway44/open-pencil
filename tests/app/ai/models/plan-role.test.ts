import { afterEach, describe, expect, test } from 'bun:test'

import { toRaw } from 'vue'

import {
  aiModelSettings,
  parseAIModelSettings,
  removeModelProfile,
  replaceAIModelSettings,
  resolveAIModelRole,
  setModelRoleAssignment
} from '@/app/ai/models/store'
import type { AIModelSettings } from '@/app/ai/models/types'

const connection = {
  id: 'connection-a',
  providerID: 'openrouter',
  customBaseURL: '',
  customAPIType: 'completions',
  credentialProfileId: 'default'
}
const profile = {
  id: 'model-a',
  name: 'Executor',
  connectionId: 'connection-a',
  modelID: 'cheap/model',
  customModelID: '',
  maxOutputTokens: 16_384,
  thinkingLevel: 'default',
  capabilities: ['tools']
}
const planner = { ...profile, id: 'model-b', name: 'Planner', modelID: 'big/model' }

/** Settings as the store reads them, which a test then installs. */
function settingsFrom(assignments: Record<string, unknown>): AIModelSettings {
  const parsed = parseAIModelSettings(stored(assignments))
  if (!parsed) throw new Error('settings did not parse')
  return parsed
}

function stored(assignments: Record<string, unknown>) {
  return { version: 1, connections: [connection], models: [profile, planner], assignments }
}

describe('the Plan role', () => {
  const before = structuredClone(toRaw(aiModelSettings.value))
  afterEach(() => replaceAIModelSettings(before))

  test('settings saved before it existed have no planner, and keep everything else', () => {
    const parsed = parseAIModelSettings(
      stored({ design: 'model-a', review: 'design', fast: null, vision: null })
    )
    expect(parsed?.assignments.plan).toBeNull()
    expect(parsed?.assignments.design).toBe('model-a')
    expect(parsed?.assignments.review).toBe('design')
  })

  test('a saved planner is kept, whether another model or the design model', () => {
    expect(
      parseAIModelSettings(stored({ design: 'model-a', plan: 'model-b' }))?.assignments.plan
    ).toBe('model-b')
    expect(
      parseAIModelSettings(stored({ design: 'model-a', plan: 'design' }))?.assignments.plan
    ).toBe('design')
  })

  test('a planner that points at a model that is gone is dropped', () => {
    expect(
      parseAIModelSettings(stored({ design: 'model-a', plan: 'model-gone' }))?.assignments.plan
    ).toBeNull()
  })

  test('the planner is assigned like any other optional role, and resolves to its model', () => {
    replaceAIModelSettings(settingsFrom({ design: 'model-a' }))
    expect(resolveAIModelRole('plan')).toBeNull()
    setModelRoleAssignment('plan', 'model-b')
    expect(aiModelSettings.value.assignments.plan).toBe('model-b')
    expect(resolveAIModelRole('plan')?.profile.modelID).toBe('big/model')
    expect(resolveAIModelRole('design')?.profile.modelID).toBe('cheap/model')
  })

  test('removing the planner model leaves no planner, and the design model alone', () => {
    replaceAIModelSettings(settingsFrom({ design: 'model-a', plan: 'model-b' }))
    removeModelProfile('model-b')
    expect(aiModelSettings.value.assignments.plan).toBeNull()
    expect(aiModelSettings.value.assignments.design).toBe('model-a')
  })
})
