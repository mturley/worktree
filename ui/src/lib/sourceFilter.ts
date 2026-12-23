import type { ResourceDTO, WorktreeSummary } from "../api/types"
import { scopeOf } from "./pageFilters"
import { serializeResourceKey } from "./resourceKey"

/** The Tasks type's value: the server's resource_types filter for task events. */
export const TASK_SOURCE = "task"

/**
 * Whether a resource type passes the page's type filter. No selection is "all
 * types", not "none". A type that does not reach the cards (task, mine, link)
 * narrows nothing here: no resource has type "task", and mine and link are
 * not types a card is sorted by.
 */
export function matchesSources(resourceType: string, type: string | null): boolean {
  return !scopeOf(type).cards || type === null || resourceType === type
}

/** Whether a resource passes the type filter and, when there is one, the key set. */
export function keepResource(r: { type: string; id: string }, type: string | null, keys: ReadonlySet<string> | null): boolean {
  return matchesSources(r.type, type) && (keys === null || !scopeOf(type).cards || keys.has(serializeResourceKey(r)))
}

/**
 * A home-page worktree card narrowed to the type filter and the subfilters'
 * resource keys: its focus resources, its related resources and its related
 * counts keep only those. Returns null when the worktree follows nothing that
 * passes, so the card can be dropped.
 *
 * `keys` is `matchingKeys`' result: null means no key filter. A type that does
 * not reach the cards leaves the card whole, keys or not.
 *
 * The related RESOURCES are narrowed as well as the counts because the card
 * draws one icon per related resource: filtering only the counts would leave
 * a filtered-out resource's icon sitting on the row. With the resources to
 * hand the counts are recounted from them; without, only the type narrows.
 *
 * The card's unread badge and edge are left as they are — they are
 * worktree-wide aggregates from the backend, with no per-type breakdown to
 * narrow them by.
 */
export function filterWorktreeBySources(w: WorktreeSummary, type: string | null, keys: string[] | null): WorktreeSummary | null {
  if (!scopeOf(type).cards || (type === null && keys === null)) return w
  const keySet = keys === null ? null : new Set(keys)
  const keep = (r: ResourceDTO) => keepResource(r, type, keySet)
  const focus = w.focus_resources.filter(keep)
  // The server always marshals this slice (internal/webui/worktrees.go:67), so
  // the absent case is defensive only.
  const related = w.related_resources?.filter(keep)
  let relatedByType: Record<string, number>
  if (keySet !== null && related) {
    relatedByType = {}
    for (const r of related) relatedByType[r.type] = (relatedByType[r.type] ?? 0) + 1
  } else {
    relatedByType = Object.fromEntries(
      Object.entries(w.related_by_type ?? {}).filter(([t, n]) => n > 0 && matchesSources(t, type)),
    )
  }
  if (focus.length === 0 && Object.keys(relatedByType).length === 0) return null
  return { ...w, focus_resources: focus, related_by_type: relatedByType, related_resources: related }
}
