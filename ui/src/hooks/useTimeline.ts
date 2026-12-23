import { useInfiniteQuery } from "@tanstack/react-query"
import { api } from "../api/client"
import type { TimelineEvent, TimelineResponse } from "../api/types"

/**
 * Events per request. Smaller than the old fixed 100 because pages are now
 * followable: the first screen arrives sooner and the rest is one click away.
 */
export const TIMELINE_PAGE_SIZE = 50

/**
 * What every timeline consumer sees. The react-query page structure is
 * flattened here on purpose — consumers render one list and a "load more"
 * control, and none of them has a reason to know about page boundaries.
 */
export interface TimelineResult {
  events: TimelineEvent[]
  isLoading: boolean
  error: unknown
  hasMore: boolean
  loadMore: () => void
  loadingMore: boolean
}

/**
 * The getNextPageParam of a feed paged `pageSize` rows at a time. A short page
 * means the server ran out of events, so there is nothing more to ask for.
 * The cursor alone cannot tell us this: next_cursor is just the last event's
 * timestamp, and is non-empty even on the final page.
 */
export function pageCursor(pageSize: number) {
  return (last: TimelineResponse): string | undefined => {
    if (last.events.length < pageSize) return undefined
    return last.next_cursor || undefined
  }
}

const nextCursor = pageCursor(TIMELINE_PAGE_SIZE)

/** A paged feed's react-query pages, as the one list every consumer renders. */
export function flatten(q: ReturnType<typeof useInfiniteQuery<TimelineResponse>>): TimelineResult {
  return {
    events: q.data?.pages.flatMap((p) => p.events) ?? [],
    // Only the first page counts as "loading"; later pages have content on
    // screen already and get the button's own spinner instead.
    isLoading: q.isLoading,
    error: q.error,
    hasMore: q.hasNextPage,
    loadMore: () => void q.fetchNextPage(),
    loadingMore: q.isFetchingNextPage,
  }
}

/** The key set's part of a query key: absent with no key filter, so that feed's cache entry is unchanged. */
function keysKey(resourceKeys: string[] | undefined): string[] {
  return resourceKeys === undefined ? [] : ["resources", [...resourceKeys].sort().join(",")]
}

/**
 * `unreadOnly` filters on the SERVER, like the source filter: the feed is
 * paginated, so dropping read events from a fetched page would leave it short
 * or empty while unread ones sat further back. So do `humansOnly` (no bots'
 * events, no CI events) and `mineOnly` (only what the user did), for the same
 * reason.
 *
 * `resourceKeys` is the subfilters' resource set (`matchingKeys`): undefined
 * means no key filter, and an empty array means no resource matches, which
 * fetches nothing (an empty `resources=` would read as no filter). The keys
 * are in the cache key either way, so "nothing matches" never shares an entry
 * with the unfiltered feed.
 */
export function useGlobalTimeline(
  archived: boolean,
  resourceTypes: string[] = [],
  unreadOnly = false,
  eventTypes: string[] = [],
  q = "",
  humansOnly = false,
  resourceKeys?: string[],
  mineOnly = false,
): TimelineResult {
  return flatten(
    useInfiniteQuery({
      // The filter is part of the key, so toggling it is a normal cache-keyed
      // fetch and toggling back is a cache hit. Sorted so the same selection
      // in a different click order reuses one cache entry. The query is only
      // appended when set, so clearing a search is a cache hit on the
      // unfiltered feed.
      queryKey: [
        "timeline", "global", archived, [...resourceTypes].sort().join(","), unreadOnly,
        [...eventTypes].sort().join(","), ...(q ? [q] : []), ...(humansOnly ? ["humans-only"] : []),
        ...(mineOnly ? ["mine-only"] : []),
        ...keysKey(resourceKeys),
      ],
      queryFn: ({ pageParam }) =>
        api.globalTimeline(archived, TIMELINE_PAGE_SIZE, pageParam, resourceTypes, unreadOnly, eventTypes, q || undefined, humansOnly, resourceKeys, mineOnly),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: nextCursor,
      enabled: resourceKeys?.length !== 0,
    }),
  )
}

export function useWorktreeTimeline(
  path: string,
  resource?: { type: string; id: string },
  resourceTypes: string[] = [],
  unreadOnly = false,
  eventTypes: string[] = [],
  q = "",
  humansOnly = false,
  resourceKeys?: string[],
  mineOnly = false,
): TimelineResult {
  return flatten(
    // The resource is part of the key so switching selection is a normal
    // cache-keyed fetch and switching back to unfiltered is a cache hit. Kept
    // as separate array elements (not a collapsed `${type}:${id}` string) so
    // the key composes cleanly with query-key matching elsewhere.
    useInfiniteQuery({
      queryKey: [
        "timeline", "worktree", path, resource?.type ?? "", resource?.id ?? "",
        [...resourceTypes].sort().join(","), unreadOnly, [...eventTypes].sort().join(","),
        ...(q ? [q] : []), ...(humansOnly ? ["humans-only"] : []),
        ...(mineOnly ? ["mine-only"] : []),
        ...keysKey(resourceKeys),
      ],
      queryFn: ({ pageParam }) =>
        api.worktreeTimeline(path, TIMELINE_PAGE_SIZE, resource, pageParam, resourceTypes, unreadOnly, eventTypes, q || undefined, humansOnly, resourceKeys, mineOnly),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: nextCursor,
      enabled: !!path && resourceKeys?.length !== 0,
    }),
  )
}
