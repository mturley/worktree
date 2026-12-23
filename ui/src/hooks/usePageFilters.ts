import { useCallback, useState } from "react"
import type { AllResourceDTO, ResourceDTO } from "../api/types"
import { eventTypesFor } from "../lib/eventTypeFilter"
import { scopeOf } from "../lib/pageFilters"
import { serializeResourceKey } from "../lib/resourceKey"
import { EMPTY_FILTER, matchesSubFilter, type ResourceFilter } from "../lib/resourceListFilter"
import { useHumansOnly } from "./useHumansOnly"
import { useMineOnly } from "./useMineOnly"

export interface PageFilters {
  type: string | null
  /** Clears `sub` and `cats`: a stale PR state must never narrow a Jira selection. */
  setType: (t: string | null) => void
  sub: ResourceFilter
  setSub: (f: ResourceFilter) => void
  cats: string[]
  setCats: (c: string[]) => void
  humansOnly: boolean
  setHumansOnly: (v: boolean) => void
  mineOnly: boolean
  setMineOnly: (v: boolean) => void
  /** Always false when the page passes none. */
  archived: boolean
  setArchived: (v: boolean) => void
  /** `resource_types` for the feed: [] unless the type reaches the feed (never `link` or `mine`). */
  feedTypes: string[]
  /** `event_types` for the feed. */
  eventTypes: string[]
  /** Whether a resource subfilter group is non-empty. */
  subActive: boolean
  /** Anything in the dropdown is on. */
  active: boolean
  /** How many are on, for the label's +N. Unreads only is not in the dropdown, so never counts. */
  count: number
  clear: () => void
}

const NO_ARCHIVED: [boolean, (v: boolean) => void] = [false, () => {}]

/** The one filter state a page's Filters dropdown edits and its panes read. */
export function usePageFilters(opts?: { archived?: [boolean, (v: boolean) => void] }): PageFilters {
  const [type, setTypeState] = useState<string | null>(null)
  const [sub, setSub] = useState<ResourceFilter>(EMPTY_FILTER)
  const [cats, setCats] = useState<string[]>([])
  const [humansOnly, setHumansOnly] = useHumansOnly()
  const [mineOnly, setMineOnly] = useMineOnly()
  const [archived, setArchived] = opts?.archived ?? NO_ARCHIVED

  const setType = useCallback((t: string | null) => {
    setTypeState(t)
    setSub(EMPTY_FILTER)
    setCats([])
  }, [])

  const clear = useCallback(() => {
    setType(null)
    setHumansOnly(false)
    setMineOnly(false)
    setArchived(false)
  }, [setType, setHumansOnly, setMineOnly, setArchived])

  const subCount = sub.prStates.length + sub.prConditions.length + sub.jiraStatuses.length
    + sub.slackChannels.length + (sub.mine ? 1 : 0)
  const count = (type ? 1 : 0) + subCount + cats.length + (humansOnly ? 1 : 0) + (mineOnly ? 1 : 0)
    + (archived ? 1 : 0)

  return {
    type, setType, sub, setSub, cats, setCats, humansOnly, setHumansOnly,
    mineOnly, setMineOnly, archived, setArchived,
    feedTypes: type && scopeOf(type).feed ? [type] : [],
    eventTypes: eventTypesFor(type ? [type] : [], cats),
    subActive: type !== null && subCount > 0,
    active: count > 0,
    count,
    clear,
  }
}

/**
 * The feed's `resources=` keys, in three states a caller must tell apart:
 *
 * - `null`: no key filter applies (no subfilter is on, or the type does not
 *   reach the feed). Fetch the feed unfiltered.
 * - `undefined`: a key filter applies but the resources have not loaded YET.
 *   HOLD the feed (do not fetch) and report loading. Fetching unfiltered here
 *   would show the wrong rows. A resources query that FAILED is a different
 *   state (`failed`): it will not load, so holding would be a permanent
 *   spinner; it gets `null`, the unfiltered feed, so activity still shows.
 * - `string[]`: the sorted, percent-encoded `type:id` keys. `[]` means no
 *   resource matches and must show an empty feed. It is never sent: an empty
 *   `resources=` is indistinguishable from an absent one on the server.
 *
 * Only the type and subfilters count (`matchesSubFilter`). Unreads only and
 * search are applied by the server to the feed itself; folding them in here
 * would double-filter and drop events.
 */
export function matchingKeys(
  resources: (AllResourceDTO | ResourceDTO)[] | undefined,
  f: Pick<PageFilters, "type" | "sub" | "subActive">,
  failed: boolean,
): string[] | null | undefined {
  if (!f.subActive || !scopeOf(f.type).feed) return null
  if (resources === undefined) return failed ? null : undefined
  return resources
    .filter((r) => matchesSubFilter(r, f.type, f.sub))
    .map((r) => serializeResourceKey({ type: r.type, id: r.id }))
    .sort()
}
