import { afterEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useWorktreeDetail } from "./useWorktreeDetail"
import { api } from "../api/client"
import { makeFilters } from "../components/filters/testFilters"
import { EMPTY_FILTER } from "../lib/resourceListFilter"
import { serializeResourceKey } from "../lib/resourceKey"

vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  api: {
    pollWorktree: vi.fn(() => Promise.resolve({ polled: false })),
    worktreeResources: vi.fn(() => Promise.resolve([])),
    worktreeTimeline: vi.fn(() => Promise.resolve({ events: [], next_cursor: "" })),
  },
}))

afterEach(cleanup)

describe("useWorktreeDetail", () => {
  it("refreshResources also invalidates tasks (follow/unfollow/regroup change task membership)", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const invalidate = vi.spyOn(qc, "invalidateQueries")
    const { result } = renderHook(() => useWorktreeDetail("/w", makeFilters()), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    })
    await act(async () => { await result.current.refreshResources() })
    expect(invalidate.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))).toContain(JSON.stringify(["tasks"]))
  })

  describe("the feed's resource keys", () => {
    const open = { type: "pr", id: "o/r#1", state: "OPEN" }
    const merged = { type: "pr", id: "o/r#2", state: "MERGED" }
    const key = (id: string) => serializeResourceKey({ type: "pr", id })
    const prOpen = makeFilters({
      type: "pr", sub: { ...EMPTY_FILTER, prStates: ["OPEN"] }, subActive: true, feedTypes: ["pr"], active: true, count: 2,
    })
    const mount = (filters: ReturnType<typeof makeFilters>) => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      return renderHook(() => useWorktreeDetail("/w", filters), {
        wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
      })
    }
    const timelineCalls = () => vi.mocked(api.worktreeTimeline).mock.calls

    it("sends the keys the subfilters keep, once the resources have loaded", async () => {
      vi.mocked(api.worktreeResources).mockResolvedValue([open, merged] as never)
      vi.mocked(api.worktreeTimeline).mockClear()
      mount(prOpen)
      await waitFor(() => expect(timelineCalls().at(-1)?.[9]).toEqual([key("o/r#1")]))
    })

    it("sends none while no subfilter is on, and fetches at once", async () => {
      vi.mocked(api.worktreeResources).mockResolvedValue([open, merged] as never)
      vi.mocked(api.worktreeTimeline).mockClear()
      const { result } = mount(makeFilters())
      await waitFor(() => expect(timelineCalls().length).toBeGreaterThan(0))
      expect(timelineCalls().at(-1)?.[9]).toBeUndefined()
      await waitFor(() => expect(result.current.timeline.isLoading).toBe(false))
    })

    it("asks for only the user's own events with My activity only on", async () => {
      vi.mocked(api.worktreeResources).mockResolvedValue([open] as never)
      vi.mocked(api.worktreeTimeline).mockClear()
      mount(makeFilters({ mineOnly: true, active: true, count: 1 }))
      await waitFor(() => expect(timelineCalls().at(-1)?.[10]).toBe(true))
    })

    it("holds the feed, loading and unfetched, until the resources have loaded", async () => {
      let release: (r: never) => void = () => {}
      vi.mocked(api.worktreeResources).mockReturnValue(new Promise((res) => { release = res as never }))
      vi.mocked(api.worktreeTimeline).mockClear()
      const { result } = mount(prOpen)
      await act(async () => {})
      expect(timelineCalls()).toHaveLength(0)
      expect(result.current.timeline.isLoading).toBe(true)
      await act(async () => { release([open] as never) })
      await waitFor(() => expect(timelineCalls().at(-1)?.[9]).toEqual([key("o/r#1")]))
    })

    it("fetches the feed unfiltered, not held, when the resources query fails", async () => {
      vi.mocked(api.worktreeResources).mockRejectedValue(new Error("boom"))
      vi.mocked(api.worktreeTimeline).mockClear()
      const { result } = mount(prOpen)
      await waitFor(() => expect(timelineCalls().length).toBeGreaterThan(0))
      expect(timelineCalls().at(-1)?.[9]).toBeUndefined()
      await waitFor(() => expect(result.current.timeline.isLoading).toBe(false))
    })

    it("shows an empty feed that is not loading, and fetches nothing, when no resource matches", async () => {
      vi.mocked(api.worktreeResources).mockResolvedValue([merged] as never)
      vi.mocked(api.worktreeTimeline).mockClear()
      const { result } = mount(prOpen)
      await waitFor(() => expect(result.current.resources.data).toBeDefined())
      expect(timelineCalls()).toHaveLength(0)
      expect(result.current.timeline.isLoading).toBe(false)
      expect(result.current.timeline.events).toEqual([])
    })
  })
})
