import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, renderHook } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { useDetailTab } from "./useDetailTab"
import { setFollowCmux } from "./useFollowCmux"
import { api } from "../api/client"
import type { CmuxResponse } from "../api/types"

const IN_CMUX: CmuxResponse = { available: true }

function wrapper(cmux: CmuxResponse = IN_CMUX) {
  vi.spyOn(api, "cmux").mockResolvedValue(cmux)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(["cmux"], cmux)
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
}

const show = (path: string, inDiff = false, cmux: CmuxResponse = IN_CMUX) =>
  renderHook(() => useDetailTab(path, inDiff), { wrapper: wrapper(cmux) })

beforeEach(() => {
  vi.restoreAllMocks()
  window.sessionStorage.clear()
})
afterEach(() => {
  cleanup()
  act(() => setFollowCmux(false))
})

describe("useDetailTab", () => {
  it("opens on Notes", () => {
    expect(show("/wt/a").result.current.tab).toBe("notes")
  })

  // It used to open on the cmux tab while syncing, on the grounds that the
  // page was the terminal's companion. In practice syncing is how you move
  // between worktrees, so that put you on a tab you had not asked for every
  // time you switched.
  it("opens on Notes while syncing too, not on the cmux tab", () => {
    act(() => setFollowCmux(true))
    expect(show("/wt/a").result.current.tab).toBe("notes")
  })

  it("opens on Code in the diff drill-down", () => {
    expect(show("/wt/a", true).result.current.tab).toBe("code")
  })

  // The worktree changes under you while syncing because the terminal moved,
  // not because you asked for another page, so the tab you were reading
  // stays put across the switch.
  it("carries the tab you chose to the next worktree while syncing", () => {
    act(() => setFollowCmux(true))
    const first = show("/wt/a")
    act(() => first.result.current.select("env"))
    expect(first.result.current.tab).toBe("env")
    cleanup()
    expect(show("/wt/b").result.current.tab).toBe("env")
  })

  it("starts each worktree over when syncing is off", () => {
    const first = show("/wt/a")
    act(() => first.result.current.select("env"))
    cleanup()
    expect(show("/wt/b").result.current.tab).toBe("notes")
  })

  it("falls back to Notes when the cmux tab is chosen and cmux goes away", () => {
    const view = show("/wt/a")
    act(() => view.result.current.select("cmux"))
    expect(view.result.current.tab).toBe("cmux")
    cleanup()
    expect(show("/wt/a", false, { available: false }).result.current.tab).toBe("notes")
  })
})
