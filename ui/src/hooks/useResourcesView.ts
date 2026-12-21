import { useMemo, useState } from "react"
import { useAllResources } from "./useAllResources"
import {
  EMPTY_FILTER, matchesFilter, sortResources, type ResourceFilter, type ResourceSortMode, type SortDir,
} from "../lib/resourceListFilter"
import { matchResource } from "../lib/search"

/**
 * The Resources tab's data and sort. The type and subfilters come from the
 * caller (the shared filter state), so the sort is the only state held here.
 * Owned by the page rather than the panel: the sort control and count sit in
 * the page's tab bar when wide, apart from the list they drive.
 */
export function useResourcesView(unreadOnly: boolean, terms: string[], type: string | null, sub: ResourceFilter) {
  const query = useAllResources()
  const [mode, setMode] = useState<ResourceSortMode>("updated")
  const [dir, setDir] = useState<SortDir>("desc")
  const all = useMemo(() => query.data ?? [], [query.data])
  const shown = useMemo(
    () => sortResources(all.filter((r) => matchesFilter(r, type, sub, unreadOnly) && (terms.length === 0 || matchResource(r, terms) !== null)), mode, dir),
    [all, type, sub, unreadOnly, terms, mode, dir],
  )
  return {
    query, all, shown, mode, setMode, dir, setDir, unreadOnly, terms,
    /** Whether anything narrows the list, so the count says "N of M". */
    filtered: type !== null || unreadOnly || terms.length > 0,
  }
}

/**
 * Temporary: holds the type and subfilters locally until the shared filter
 * state reaches the home page and panel (Tasks 8 and 9), which then call
 * useResourcesView directly and this goes away.
 */
export function useLocalResourcesView(unreadOnly: boolean, terms: string[] = []) {
  const [type, setType] = useState<string | null>(null)
  const [filter, setFilter] = useState<ResourceFilter>(EMPTY_FILTER)
  const view = useResourcesView(unreadOnly, terms, type, filter)
  return { ...view, type, setType, filter, setFilter }
}

export type ResourcesView = ReturnType<typeof useLocalResourcesView>
