import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { act, render, cleanup, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MantineProvider } from "@mantine/core"
import { CmuxFollower } from "./CmuxFollower"
import { lastCmuxFocus, onCmuxFocus } from "../lib/cmuxFocusBus"
import { setFollowCmux } from "../hooks/useFollowCmux"
import { api } from "../api/client"

// Its own file, as the banner's version of this was: the page-load case
// needs a bus that has seen nothing yet, and the bus is module state.

const A = "/wt/repo/a"
const B = "/wt/repo/b"
const pageOf = (p: string) => `/worktree/${encodeURIComponent(p)}`

const wrap = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MantineProvider>
      <QueryClientProvider client={qc}><CmuxFollower /></QueryClientProvider>
    </MantineProvider>,
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
  window.sessionStorage.clear()
  window.history.replaceState({}, "", pageOf(A))
})
afterEach(() => {
  cleanup()
  act(() => setFollowCmux(false))
})

describe("CmuxFollower, on a page loaded already syncing", () => {
  // Both halves matter. Not moving, because a deep link was pointed
  // somewhere on purpose. Recording, because the focus catch-up acts only on
  // a position that CHANGED — with nothing to compare against, the first
  // window focus would move the tab, which is the same yank one event later.
  it("records where cmux is without moving the tab", async () => {
    const asked = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W9", path: B })
    const heard = vi.fn()
    const off = onCmuxFocus(heard)
    act(() => setFollowCmux(true))
    wrap()
    await waitFor(() => expect(lastCmuxFocus()?.workspace_id).toBe("W9"))
    expect(asked).toHaveBeenCalledTimes(1)
    expect(heard).not.toHaveBeenCalled()
    expect(window.location.pathname).toBe(pageOf(A))
    off()
  })

  it("asks nothing at all when syncing is off", async () => {
    const asked = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W9", path: B })
    wrap()
    await act(async () => {})
    expect(asked).not.toHaveBeenCalled()
  })
})
