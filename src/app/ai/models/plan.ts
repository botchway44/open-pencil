import { createAIModelRuntime, type AIModelRuntime } from '@/app/ai/models/runtime'
import { aiModelSettings } from '@/app/ai/models/store'

/**
 * The model assigned to Plan, which writes the plan the Design model then carries out. "Same as
 * Design" and no model both give null: planning with the model that would do the work adds a
 * request and saves nothing, so nothing changes until a model of its own is assigned. A planner
 * that cannot be reached, as one whose key is gone, gives null as well: a plan never fails a chat.
 */
export async function planRuntime(
  createRuntime: typeof createAIModelRuntime = createAIModelRuntime
): Promise<AIModelRuntime | null> {
  const assignment = aiModelSettings.value.assignments.plan
  if (assignment === null || assignment === 'design') return null
  return createRuntime('plan').catch(() => null)
}
