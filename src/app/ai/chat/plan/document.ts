import { resolveReferencedNodes } from '@/app/ai/chat/context'
import type { EditorStore } from '@/app/editor/active-store'

/**
 * What the planner is told about the document: the page, what is selected, and the layers at the
 * top of the page, by name and kind alone. The planner is a bigger model, so the cost of its
 * request is what it reads: this stays a few dozen lines however large the document is, and the
 * Design model finds what the plan names with its own tools.
 */
export function describeDocument(store: Pick<EditorStore, 'graph' | 'state'>): string {
  const { graph, state } = store
  const page = graph.getNode(state.currentPageId)
  const selected = resolveReferencedNodes(graph, [...state.selectedIds])
  const top = resolveReferencedNodes(graph, page?.childIds ?? [])
  const more = (page?.childIds.length ?? 0) - top.length
  const line = ({ name, type }: { name: string; type: string }) => `- ${name} (${type})`
  return [
    `Page: ${page?.name ?? 'Untitled'}`,
    ...(selected.length > 0 ? ['Selected:', ...selected.map(line)] : ['Nothing is selected.']),
    ...(top.length > 0 ? ['Layers on the page:', ...top.map(line)] : []),
    ...(more > 0 ? [`…and ${more} more`] : [])
  ].join('\n')
}
