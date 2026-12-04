import { answersQuestions, askModel } from '@/app/ai/models/ask'
import { planRuntime } from '@/app/ai/models/plan'
import { renderPrompt } from '@/app/ai/prompts/engine'

/** What the planner answers with when a request is one simple edit. */
export const NO_PLAN = 'NO_PLAN'
/** A plan is a few short lines; the model is cut off well past that. */
const MAX_PLAN_TOKENS = 700
const MAX_PLAN_STEPS = 8

/** What planning reaches outside the app, which tests replace. */
export interface PlanDependencies {
  plan: typeof planRuntime
  ask: typeof askModel
  render: typeof renderPrompt
}

const DEFAULT_DEPENDENCIES: PlanDependencies = {
  plan: planRuntime,
  ask: askModel,
  render: renderPrompt
}

/**
 * A plan for a request, written by the Plan model before the Design model starts. Null when no
 * model is assigned to Plan, it cannot be asked, the request is a simple edit, the plan is empty,
 * the request was stopped, or anything fails: the message then goes to the Design model on its
 * own, as it did before there was a planner.
 */
export async function requestPlan(
  input: { request: string; document: string; signal?: AbortSignal },
  { plan, ask, render }: PlanDependencies = DEFAULT_DEPENDENCIES
): Promise<string | null> {
  if (input.signal?.aborted) return null
  const runtime = await plan()
  if (!runtime || !answersQuestions(runtime) || input.signal?.aborted) return null
  try {
    // Inside the try: a prompt that cannot be filled sends the message without a plan too.
    const text = await render('plan', {
      request: input.request,
      document: input.document,
      max_steps: MAX_PLAN_STEPS
    })
    const answer = (
      await ask(runtime, { text, maxOutputTokens: MAX_PLAN_TOKENS, signal: input.signal })
    ).trim()
    if (!answer || answer === NO_PLAN || input.signal?.aborted) return null
    return answer
  } catch {
    return null
  }
}
