import { describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { api } from "../api/client"
import { useGlobalTimeline, useWorktreeTimeline } from "./useTimeline"

describe("useGlobalTimeline q", () => {
  it("passes q to the API and keys the cache by it", async () => {
    const spy = vi.spyOn(api, "globalTimeline").mockResolvedValue({ events: [], next_cursor: "" })
    const qc = new QueryClient()
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    renderHook(() => useGlobalTimeline(false, [], false, [], "oauth"), { wrapper })
    await waitFor(() => expect(spy).toHaveBeenCalled())
    expect(spy.mock.calls[0][6]).toBe("oauth")
    // No query keeps the pre-search key, so clearing a search is a cache hit.
    expect(qc.getQueryCache().find({ queryKey: ["timeline", "global", false, "", false, "", "oauth"] })).toBeTruthy()
    renderHook(() => useGlobalTimeline(false, [], false, []), { wrapper })
    expect(qc.getQueryCache().find({ queryKey: ["timeline", "global", false, "", false, ""], exact: true })).toBeTruthy()
  })
})

describe("the resource key set", () => {
  const setup = () => {
    const qc = new QueryClient()
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    return { qc, wrapper }
  }

  it("is sent to the API, and keys the cache by its sorted keys", async () => {
    const spy = vi.spyOn(api, "globalTimeline").mockResolvedValue({ events: [], next_cursor: "" })
    const { qc, wrapper } = setup()
    renderHook(() => useGlobalTimeline(false, [], false, [], "", false, ["pr:b", "pr:a"]), { wrapper })
    await waitFor(() => expect(spy).toHaveBeenCalled())
    expect(spy.mock.calls[0][8]).toEqual(["pr:b", "pr:a"])
    expect(qc.getQueryCache().find({ queryKey: ["timeline", "global", false, "", false, "", "resources", "pr:a,pr:b"], exact: true })).toBeTruthy()
  })

  it("fetches nothing for an empty set, and never shares the unfiltered feed's entry", async () => {
    const spy = vi.spyOn(api, "globalTimeline").mockResolvedValue({ events: [{ id: 1 }], next_cursor: "" } as never)
    const { qc, wrapper } = setup()
    const open = renderHook(() => useGlobalTimeline(false, [], false, []), { wrapper })
    await waitFor(() => expect(open.result.current.events).toHaveLength(1))
    spy.mockClear()
    const none = renderHook(() => useGlobalTimeline(false, [], false, [], "", false, []), { wrapper })
    expect(none.result.current.events).toEqual([])
    expect(none.result.current.isLoading).toBe(false)
    expect(spy).not.toHaveBeenCalled()
    expect(qc.getQueryCache().find({ queryKey: ["timeline", "global", false, "", false, "", "resources", ""], exact: true })).toBeTruthy()
  })

  it("holds a worktree's feed the same way", () => {
    const spy = vi.spyOn(api, "worktreeTimeline").mockResolvedValue({ events: [], next_cursor: "" })
    const { wrapper } = setup()
    renderHook(() => useWorktreeTimeline("/wt", undefined, [], false, [], "", false, []), { wrapper })
    expect(spy).not.toHaveBeenCalled()
  })
})

describe("My activity only", () => {
  const wrapper = () => {
    const qc = new QueryClient()
    return ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  }

  it("fetches the global feed again rather than reusing the whole one", async () => {
    const spy = vi.spyOn(api, "globalTimeline").mockReset().mockResolvedValue({ events: [], next_cursor: "" })
    const { rerender } = renderHook(({ mine }) => useGlobalTimeline(false, [], false, [], "", false, undefined, mine), { wrapper: wrapper(), initialProps: { mine: false } })
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
    rerender({ mine: true })
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2))
    expect(spy.mock.calls.map((c) => c[9])).toEqual([false, true])
  })

  it("fetches a worktree's feed again too", async () => {
    const spy = vi.spyOn(api, "worktreeTimeline").mockReset().mockResolvedValue({ events: [], next_cursor: "" })
    const { rerender } = renderHook(({ mine }) => useWorktreeTimeline("/wt", undefined, [], false, [], "", false, undefined, mine), { wrapper: wrapper(), initialProps: { mine: false } })
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
    rerender({ mine: true })
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2))
    expect(spy.mock.calls.map((c) => c[10])).toEqual([false, true])
  })
})
