import { useEffect, useMemo } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { api } from "../api/client"
import { useWorktreeTimeline } from "./useTimeline"
import { matchingKeys, type PageFilters } from "./usePageFilters"

/**
 * The worktree's resources and its unified feed, narrowed by the page's filters.
 * The subfilters narrow the feed by resource, so its keys come from the
 * resources this hook loads (matchingKeys): the feed is held, and reports
 * loading, until they have, and is empty, never unfiltered, when none match.
 */
export function useWorktreeDetail(path: string, filters: PageFilters, unreadOnly = false, q = "") {
  const qc = useQueryClient()
  useEffect(() => {
    if (!path) return
    // poll-on-view-if-stale, then refresh resources + timeline
    api.pollWorktree(path).then((res) => {
      if (res.polled) {
        qc.invalidateQueries({ queryKey: ["timeline", "worktree", path] })
        qc.invalidateQueries({ queryKey: ["resources", path] })
      }
    }).catch(() => {})
  }, [path, qc])

  const resources = useQuery({ queryKey: ["resources", path], queryFn: () => api.worktreeResources(path), enabled: !!path })
  const { type, sub, subActive } = filters
  const resourceKeys = useMemo(
    () => matchingKeys(resources.data, { type, sub, subActive }, resources.isError),
    [resources.data, resources.isError, type, sub, subActive],
  )
  const feed = useWorktreeTimeline(
    path, undefined, filters.feedTypes, unreadOnly, filters.eventTypes, q, filters.humansOnly,
    // Held (undefined) fetches nothing, as does a filter that matches nothing.
    resourceKeys === null ? undefined : resourceKeys ?? [],
    filters.mineOnly,
  )
  const timeline = { ...feed, isLoading: feed.isLoading || resourceKeys === undefined }
  // For changes to which resources are followed or how they are grouped.
  // Those also change which tasks belong to the worktree and to each
  // resource, so the task lists refetch along with the resources.
  const refreshResources = async () => {
    void qc.invalidateQueries({ queryKey: ["tasks"] })
    return resources.refetch()
  }
  return { resources, timeline, refreshResources }
}
