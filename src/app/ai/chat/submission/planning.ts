/** The plan the Plan model writes for a request, or null for none; stopped through `signal`. */
export type Planner = (text: string, signal: AbortSignal) => Promise<string | null>

/**
 * Asks the planner for a request's plan, one at a time, and lets a cancel stop the one being
 * written. A planner that fails never fails the message, which goes without a plan.
 */
export function createPlanning(planner: Planner | undefined) {
  let active: AbortController | null = null
  return {
    async plan(text: string): Promise<string | null> {
      if (!planner) return null
      const controller = new AbortController()
      active = controller
      try {
        return await planner(text, controller.signal)
      } catch {
        return null
      } finally {
        if (active === controller) active = null
      }
    },
    cancel(): void {
      active?.abort()
    }
  }
}
