import { afterEach, beforeEach, describe, it, expect, vi, type MockInstance } from "vitest"
import { act, render, cleanup, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MantineProvider, Modal } from "@mantine/core"
import { useState } from "react"
import { CATCH_UP_DEBOUNCE_MS, CmuxFollower, TWO_WAY_GUARD_MS, worktreeAt } from "./CmuxFollower"
import { FollowCmuxToggle } from "./FollowCmuxToggle"
import { FollowingCmuxBanner } from "./FollowingCmuxBanner"
import { emitCmuxFocus, lastCmuxFocus } from "../lib/cmuxFocusBus"
import { setFollowCmux, FOLLOW_CMUX_KEY } from "../hooks/useFollowCmux"
import { isCmuxTwoWaySync, setCmuxTwoWaySync } from "../hooks/useCmuxTwoWaySync"
import { useUnsavedChanges } from "../lib/unsavedChanges"
import { api } from "../api/client"
import { navigate } from "wouter/use-browser-location"

const A = "/wt/repo/a"
const B = "/wt/repo/b"
const pageOf = (p: string) => `/worktree/${encodeURIComponent(p)}`

function Dirty() {
  useUnsavedChanges(true)
  return null
}

const wrap = (children: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MantineProvider>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </MantineProvider>,
  )
}

const focus = (path: string) => act(() => emitCmuxFocus({ workspace_id: "W", path }))

beforeEach(() => {
  vi.restoreAllMocks()
  window.sessionStorage.clear()
  window.history.replaceState({}, "", pageOf(A))
})
afterEach(() => {
  cleanup()
  act(() => setFollowCmux(false))
  act(() => setCmuxTwoWaySync(false))
})

describe("worktreeAt", () => {
  it("reads the worktree path off a detail page location", () => {
    expect(worktreeAt(pageOf(A))).toBe(A)
    expect(worktreeAt("/")).toBeNull()
  })
})

describe("CmuxFollower", () => {
  it("does nothing while following is off", () => {
    wrap(<CmuxFollower />)
    focus(B)
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("opens the focused workspace's worktree when following", () => {
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    focus(B)
    expect(window.location.pathname).toBe(pageOf(B))
  })

  it("keeps following across its own navigation", () => {
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    focus(B)
    focus(A)
    expect(window.location.pathname).toBe(pageOf(A))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("keeps following when the user goes from a worktree back to the list", () => {
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    act(() => navigate("/"))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("keeps following when the user opens another worktree themselves", () => {
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("moves on to the next cmux switch after the user opened a worktree themselves", () => {
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    focus("/wt/repo/c")
    expect(window.location.pathname).toBe(pageOf("/wt/repo/c"))
  })

  it("stays on when the user goes from the list to a worktree", () => {
    window.history.replaceState({}, "", "/")
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("stays put for a workspace with no worktree", () => {
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    focus("")
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("asks before discarding unsaved changes; discarding follows", async () => {
    act(() => setFollowCmux(true))
    wrap(<><CmuxFollower /><Dirty /></>)
    focus(B)
    expect(window.location.pathname).toBe(pageOf(A))
    await userEvent.click(await screen.findByRole("button", { name: /discard and follow/i }))
    expect(window.location.pathname).toBe(pageOf(B))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("does not count its own prompt as an open modal", async () => {
    act(() => setFollowCmux(true))
    wrap(<><CmuxFollower /><Dirty /></>)
    focus(B)
    await screen.findByRole("button", { name: /discard and follow/i })
    focus("/wt/repo/c")
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.queryByRole("button", { name: "Close modal and follow" })).toBeNull()
    await userEvent.click(screen.getByRole("button", { name: /discard and follow/i }))
    expect(window.location.pathname).toBe(pageOf("/wt/repo/c"))
  })

  it("staying keeps the page and turns following off", async () => {
    act(() => setFollowCmux(true))
    wrap(<><CmuxFollower /><Dirty /></>)
    focus(B)
    await userEvent.click(await screen.findByRole("button", { name: /stay and stop following/i }))
    expect(window.location.pathname).toBe(pageOf(A))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("false")
    focus(B)
    expect(window.location.pathname).toBe(pageOf(A))
  })
})

describe("CmuxFollower, after the user navigated", () => {
  it("still asks before discarding unsaved changes, and staying turns following off", async () => {
    act(() => setFollowCmux(true))
    wrap(<><CmuxFollower /><Dirty /></>)
    act(() => navigate(pageOf(B)))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
    focus("/wt/repo/c")
    expect(window.location.pathname).toBe(pageOf(B))
    await userEvent.click(await screen.findByRole("button", { name: /stay and stop following/i }))
    expect(window.location.pathname).toBe(pageOf(B))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("false")
  })
})

describe("CmuxFollower, two-way sync", () => {
  const C = "/wt/repo/c"
  const cmuxState = (bSelected = false) => ({
    available: true,
    matches: {
      [A]: [{ ref: "workspace:1", title: "a", selected: !bSelected }],
      [B]: [{ ref: "workspace:2", title: "b", selected: bSelected }],
    },
  })
  const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  let cmux: MockInstance<typeof api.cmux>
  let select: MockInstance<typeof api.cmuxSelect>

  beforeEach(() => {
    act(() => setFollowCmux(true))
    act(() => setCmuxTwoWaySync(true))
    cmux = vi.spyOn(api, "cmux").mockResolvedValue(cmuxState())
    select = vi.spyOn(api, "cmuxSelect").mockResolvedValue({ ok: true })
  })

  it("switches cmux when the user opens another worktree", async () => {
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:2"))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("switches cmux when going from the list to a worktree", async () => {
    window.history.replaceState({}, "", "/")
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:2"))
  })

  it("keeps following and leaves cmux alone on the home page", async () => {
    wrap(<CmuxFollower />)
    act(() => navigate("/"))
    await tick()
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
    expect(select).not.toHaveBeenCalled()
  })

  it("does not re-select a workspace cmux already has selected", async () => {
    cmux.mockResolvedValue(cmuxState(true))
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await tick()
    expect(cmux).toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  // The cached cmux snapshot is up to 30s old, and it says which workspace is
  // SELECTED — so trusting it here skipped the switch whenever cmux had moved
  // on since, which is most of the time once the strip makes it easy to
  // revisit a worktree you were just in. The user's own navigation asks cmux
  // where it really is.
  it("switches even when a stale cache says cmux already has that workspace", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(["cmux"], cmuxState(true))
    cmux.mockResolvedValue(cmuxState(false))
    render(
      <MantineProvider>
        <QueryClientProvider client={qc}><CmuxFollower /></QueryClientProvider>
      </MantineProvider>,
    )
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:2"))
  })

  // A workspace created since that snapshot was taken is not in it at all,
  // which looked the same from here: no matches, no switch.
  it("switches to a workspace the stale cache has never heard of", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(["cmux"], { available: true, matches: {} })
    cmux.mockResolvedValue(cmuxState(false))
    render(
      <MantineProvider>
        <QueryClientProvider client={qc}><CmuxFollower /></QueryClientProvider>
      </MantineProvider>,
    )
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:2"))
  })

  it("leaves cmux alone for a worktree with no workspace", async () => {
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(C)))
    await tick()
    expect(cmux).toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("never echoes its own navigation back to cmux", async () => {
    wrap(<CmuxFollower />)
    focus(B)
    expect(window.location.pathname).toBe(pageOf(B))
    await tick()
    expect(select).not.toHaveBeenCalled()
  })

  it("ignores a stale focus event for the worktree just left", async () => {
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalled())
    focus(A)
    expect(window.location.pathname).toBe(pageOf(B))
  })

  it("still ignores a stale focus event for the worktree just left, after the user opened it themselves", async () => {
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:2"))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
    focus(A)
    expect(window.location.pathname).toBe(pageOf(B))
  })

  it("follows again once cmux confirms the switch", async () => {
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalled())
    focus(B)
    focus(A)
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("follows again after the guard window", async () => {
    let now = 1_000_000
    vi.spyOn(Date, "now").mockImplementation(() => now)
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalled())
    now += TWO_WAY_GUARD_MS + 1
    focus(A)
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("a failed switch clears the guard", async () => {
    select.mockResolvedValue({ ok: false, error: "x" })
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalled())
    await tick()
    focus(A)
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("a rejected switch clears the guard", async () => {
    select.mockRejectedValue(new Error("down"))
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalled())
    await tick()
    focus(A)
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("fetches cmux state when none is cached", async () => {
    wrap(<CmuxFollower />)
    expect(cmux).not.toHaveBeenCalled()
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:2"))
    expect(cmux).toHaveBeenCalled()
  })

  /** A promise and its resolver, to hold a request open. */
  function deferred<T>() {
    let resolve!: (v: T) => void
    const promise = new Promise<T>((r) => { resolve = r })
    return { promise, resolve }
  }
  const D = "/wt/repo/d"
  const wide = {
    available: true,
    matches: {
      [A]: [{ ref: "workspace:1", title: "a", selected: true }],
      [B]: [{ ref: "workspace:2", title: "b", selected: false }],
      [C]: [{ ref: "workspace:3", title: "c", selected: false }],
      [D]: [{ ref: "workspace:4", title: "d", selected: false }],
    },
  }

  it("guards against stale events while it is still looking up the workspace", async () => {
    const lookup = deferred<typeof wide>()
    cmux.mockReturnValue(lookup.promise)
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    focus(A)
    expect(window.location.pathname).toBe(pageOf(B))
    await act(async () => { lookup.resolve(wide) })
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:2"))
  })

  it("skips a switch for a worktree the user has already left", async () => {
    const lookup = deferred<typeof wide>()
    cmux.mockReturnValue(lookup.promise)
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    act(() => navigate(pageOf(C)))
    await act(async () => { lookup.resolve(wide) })
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:3"))
    expect(select).not.toHaveBeenCalledWith("workspace:2")
  })

  it("sends one switch at a time, and only the latest of those queued", async () => {
    cmux.mockResolvedValue(wide)
    const first = deferred<{ ok: boolean }>()
    select.mockReturnValueOnce(first.promise)
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:2"))
    act(() => navigate(pageOf(C)))
    act(() => navigate(pageOf(D)))
    await tick()
    expect(select).toHaveBeenCalledTimes(1)
    await act(async () => { first.resolve({ ok: true }) })
    await waitFor(() => expect(select).toHaveBeenCalledWith("workspace:4"))
    expect(select).not.toHaveBeenCalledWith("workspace:3")
    // cmux's late report of B must not pull the tab back from D.
    focus(B)
    expect(window.location.pathname).toBe(pageOf(D))
  })

  it("does nothing while following is off", async () => {
    act(() => setFollowCmux(false))
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await tick()
    expect(select).not.toHaveBeenCalled()
  })
})

describe("CmuxFollower with a modal open", () => {
  const C = "/wt/repo/c"

  /** A modal the test can close, as the user would. */
  function Dialog({ name = "dialog", children }: { name?: string; children?: React.ReactNode }) {
    const [opened, setOpened] = useState(true)
    return (
      <Modal opened={opened} onClose={() => setOpened(false)} title={name} transitionProps={{ duration: 0 }}>
        <button onClick={() => setOpened(false)}>close {name}</button>
        {children}
      </Modal>
    )
  }
  const closeDialog = (name = "dialog") => userEvent.click(screen.getByRole("button", { name: `close ${name}` }))
  const prompt = {
    stop: { name: "Stop following cmux" },
    ignore: { name: "Ignore this switch" },
  }
  const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

  beforeEach(() => act(() => setFollowCmux(true)))

  it("asks rather than leaving an open modal", async () => {
    wrap(<><CmuxFollower /><Dialog /></>)
    focus(B)
    expect(await screen.findByRole("button", prompt.stop)).toBeInTheDocument()
    expect(screen.getByRole("button", prompt.ignore)).toBeInTheDocument()
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("asks under nested modals too", async () => {
    wrap(<><CmuxFollower /><Dialog name="outer"><Dialog name="inner" /></Dialog></>)
    await closeDialog("inner")
    focus(B)
    expect(await screen.findByRole("button", prompt.ignore)).toBeInTheDocument()
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("Stop following cmux stays and turns following off", async () => {
    wrap(<><CmuxFollower /><Dialog /></>)
    focus(B)
    await userEvent.click(await screen.findByRole("button", prompt.stop))
    expect(window.location.pathname).toBe(pageOf(A))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("false")
  })

  it("Ignore this switch stays and keeps following", async () => {
    wrap(<><CmuxFollower /><Dialog /></>)
    focus(B)
    await userEvent.click(await screen.findByRole("button", prompt.ignore))
    expect(screen.queryByRole("button", prompt.ignore)).toBeNull()
    expect(window.location.pathname).toBe(pageOf(A))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("an ignored switch is not made later, when the modal closes", async () => {
    wrap(<><CmuxFollower /><Dialog /></>)
    focus(B)
    await userEvent.click(await screen.findByRole("button", prompt.ignore))
    await closeDialog()
    await tick()
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("after ignoring, the next switch follows once no modal is open", async () => {
    wrap(<><CmuxFollower /><Dialog /></>)
    focus(B)
    await userEvent.click(await screen.findByRole("button", prompt.ignore))
    await closeDialog()
    focus(C)
    expect(window.location.pathname).toBe(pageOf(C))
  })

  it("after ignoring, the next switch asks again while the modal is still open", async () => {
    wrap(<><CmuxFollower /><Dialog /></>)
    focus(B)
    await userEvent.click(await screen.findByRole("button", prompt.ignore))
    focus(C)
    expect(await screen.findByRole("button", prompt.ignore)).toBeInTheDocument()
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("a second switch while asking names the latest worktree", async () => {
    wrap(<><CmuxFollower /><Dialog /></>)
    focus(B)
    await screen.findByRole("button", prompt.ignore)
    focus(C)
    expect(await screen.findByText("c")).toBeInTheDocument()
  })
})

describe("FollowCmuxToggle", () => {
  it("is hidden when the server is not running in cmux", async () => {
    vi.spyOn(api, "cmux").mockResolvedValue({ available: false })
    wrap(<FollowCmuxToggle />)
    await act(async () => {})
    expect(screen.queryByRole("switch", { name: /follow cmux/i })).toBeNull()
  })

  it("opens cmux's current worktree when turned on", async () => {
    vi.spyOn(api, "cmux").mockResolvedValue({ available: true, matches: {} })
    const focused = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W", path: B })
    wrap(<><CmuxFollower /><FollowCmuxToggle /></>)
    await userEvent.click(await screen.findByRole("switch", { name: /follow cmux/i }))
    expect(focused).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(window.location.pathname).toBe(pageOf(B)))
    // Its own navigation: following stays on.
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("does not ask cmux when turned off", async () => {
    act(() => setFollowCmux(true))
    vi.spyOn(api, "cmux").mockResolvedValue({ available: true, matches: {} })
    const focused = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W", path: B })
    wrap(<><CmuxFollower /><FollowCmuxToggle /></>)
    await userEvent.click(await screen.findByRole("switch", { name: /follow cmux/i }))
    expect(focused).not.toHaveBeenCalled()
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("persists to sessionStorage when turned on", async () => {
    vi.spyOn(api, "cmux").mockResolvedValue({ available: true, matches: {} })
    vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "", path: "" })
    wrap(<FollowCmuxToggle />)
    await userEvent.click(await screen.findByRole("switch", { name: /follow cmux/i }))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })
})

describe("FollowingCmuxBanner", () => {
  it("is hidden while following is off", () => {
    wrap(<FollowingCmuxBanner />)
    expect(screen.queryByRole("button", { name: /stop following/i })).toBeNull()
  })

  it("turns following off from its button", async () => {
    act(() => setFollowCmux(true))
    wrap(<FollowingCmuxBanner />)
    await userEvent.click(screen.getByRole("button", { name: /stop following/i }))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("false")
    expect(screen.queryByRole("button", { name: /stop following/i })).toBeNull()
  })

  it("offers two-way sync, off by default", () => {
    act(() => setFollowCmux(true))
    wrap(<FollowingCmuxBanner />)
    expect(screen.getByRole("switch", { name: "Two-way sync" })).not.toBeChecked()
    expect(screen.getByText(/^Following cmux:/)).toBeInTheDocument()
  })

  it("turning it on persists and changes the text", async () => {
    act(() => setFollowCmux(true))
    wrap(<FollowingCmuxBanner />)
    await userEvent.click(screen.getByRole("switch", { name: "Two-way sync" }))
    expect(window.sessionStorage.getItem("worktree.cmuxTwoWaySync")).toBe("true")
    expect(screen.getByText(
      /^Synced with cmux: switching workspaces there opens their worktrees here, and opening a worktree here switches cmux to it\.$/,
    )).toBeInTheDocument()
  })

  it("stop following keeps the two-way choice", async () => {
    act(() => setFollowCmux(true))
    act(() => setCmuxTwoWaySync(true))
    wrap(<FollowingCmuxBanner />)
    await userEvent.click(screen.getByRole("button", { name: /stop following/i }))
    expect(screen.queryByRole("switch", { name: "Two-way sync" })).toBeNull()
    expect(isCmuxTwoWaySync()).toBe(true)
  })
})

describe("catching up after being away", () => {
  const regainFocus = async () => {
    await act(async () => { window.dispatchEvent(new Event("focus")) })
  }

  // The window has heard where cmux is — a live event, or the banner's
  // load-time check. A catch-up acts only on a workspace that differs from
  // it, so these tests name one explicitly rather than inheriting whatever
  // the previous test left on the bus.
  beforeEach(() => {
    act(() => emitCmuxFocus({ workspace_id: "W0", path: A }))
  })

  it("goes to cmux's worktree when the window regains focus", async () => {
    const asked = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: B })
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await regainFocus()
    await waitFor(() => expect(window.location.pathname).toBe(pageOf(B)))
    expect(asked).toHaveBeenCalled()
  })

  it("does not ask cmux at all while following is off", async () => {
    const asked = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: B })
    wrap(<CmuxFollower />)
    await regainFocus()
    expect(asked).not.toHaveBeenCalled()
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("stays put when cmux is already on this worktree", async () => {
    vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: A })
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await regainFocus()
    expect(window.location.pathname).toBe(pageOf(A))
  })

  // The id alone is not the position: a workspace keeps its id while the
  // worktree it matches changes under it (one registered or unregistered
  // while this window was away), and that is a switch to catch up on.
  it("catches up when cmux's workspace keeps its id but matches another worktree", async () => {
    vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W0", path: B })
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await regainFocus()
    await waitFor(() => expect(window.location.pathname).toBe(pageOf(B)))
  })

  it("stays put when cmux's workspace has no worktree", async () => {
    vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: "" })
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await regainFocus()
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("asks before discarding unsaved changes rather than catching up", async () => {
    vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: B })
    act(() => setFollowCmux(true))
    wrap(<><Dirty /><CmuxFollower /></>)
    await regainFocus()
    expect(await screen.findByText("Unsaved changes")).toBeInTheDocument()
    expect(window.location.pathname).toBe(pageOf(A))
  })

  it("asks cmux once when focus and visibilitychange both fire", async () => {
    const asked = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: A })
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await act(async () => {
      window.dispatchEvent(new Event("focus"))
      document.dispatchEvent(new Event("visibilitychange"))
    })
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it("asks again once the debounce window has passed", async () => {
    const asked = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: A })
    const now = vi.spyOn(Date, "now")
    now.mockReturnValue(1_000)
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await regainFocus()
    now.mockReturnValue(1_000 + CATCH_UP_DEBOUNCE_MS + 1)
    await regainFocus()
    expect(asked).toHaveBeenCalledTimes(2)
  })

  it("ignores an empty answer, so a cmux lookup failure does not blank the banner", async () => {
    // The server reports a failed cmux lookup as an empty message, the same
    // shape as "no workspace". Emitting it would overwrite a recorded
    // workspace name and the banner's yellow no-worktree state on every focus.
    act(() => emitCmuxFocus({ workspace_id: "W", path: "" }))
    vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "", path: "" })
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await regainFocus()
    expect(lastCmuxFocus()?.workspace_id).toBe("W")
  })

  it("stays silent while the document is hidden", async () => {
    const asked = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: B })
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await regainFocus()
    expect(asked).not.toHaveBeenCalled()
    hidden.mockRestore()
  })

  it("stays put when cmux has not moved since this window last heard from it", async () => {
    // Follow on, two-way sync off — the default. Nothing this window does is
    // ever sent to cmux, so cmux keeps answering the workspace the tab
    // started on and no two-way guard is ever set. Without a change check,
    // every window focus drags the tab back off wherever the user went, for
    // ever, with no cmux switch at all.
    act(() => emitCmuxFocus({ workspace_id: "WA", path: A }))
    vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "WA", path: A })
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    act(() => navigate(pageOf(B)))
    await regainFocus()
    expect(window.location.pathname).toBe(pageOf(B))
  })

  it("still follows a switch that really happened while the window was away", async () => {
    act(() => emitCmuxFocus({ workspace_id: "WA", path: A }))
    vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "WB", path: B })
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await regainFocus()
    await waitFor(() => expect(window.location.pathname).toBe(pageOf(B)))
  })

  it("does not catch up merely on mount, so a deep link is not yanked away", async () => {
    const asked = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: B })
    act(() => setFollowCmux(true))
    wrap(<CmuxFollower />)
    await act(async () => {})
    expect(asked).not.toHaveBeenCalled()
    expect(window.location.pathname).toBe(pageOf(A))
  })
})

describe("under the mac bridge", () => {
  const macBridge = () => vi.stubGlobal("webkit", { messageHandlers: { worktree: { postMessage: vi.fn() } } })
  afterEach(() => vi.unstubAllGlobals())

  // Seeds the cmux query rather than mocking the fetch: without data the
  // toggle hides anyway, and a test that cannot tell "hidden by the bridge"
  // from "hidden because cmux is unknown" proves nothing.
  const wrapWithCmux = (children: React.ReactNode, available = true) => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    qc.setQueryData(["cmux"], { available })
    return render(
      <MantineProvider>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </MantineProvider>,
    )
  }

  it("still renders the Follow cmux toggle in a browser", () => {
    wrapWithCmux(<FollowCmuxToggle />)
    expect(screen.getByLabelText("Follow cmux")).toBeInTheDocument()
  })

  it("hides the page's Follow cmux toggle under the mac bridge", () => {
    macBridge()
    wrapWithCmux(<FollowCmuxToggle />)
    expect(screen.queryByLabelText("Follow cmux")).not.toBeInTheDocument()
  })

  it("keeps the banner's Stop following in a browser", () => {
    act(() => setFollowCmux(true))
    wrapWithCmux(<FollowingCmuxBanner />)
    expect(screen.getByRole("button", { name: "Stop following" })).toBeInTheDocument()
  })

  it("hides the banner's Stop following under the mac bridge, keeping two-way sync", () => {
    macBridge()
    act(() => setFollowCmux(true))
    wrapWithCmux(<FollowingCmuxBanner />)
    expect(screen.getByLabelText("Two-way sync")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Stop following" })).not.toBeInTheDocument()
  })

  it("brings Stop following back when cmux goes away under the mac bridge", () => {
    // The toolbar toggle hides when cmux is unavailable, so if the banner's
    // button stayed hidden too there would be no way at all to stop
    // following - and sessionStorage survives a reload, so it would stick.
    macBridge()
    act(() => setFollowCmux(true))
    wrapWithCmux(<FollowingCmuxBanner />, false)
    expect(screen.getByRole("button", { name: "Stop following" })).toBeInTheDocument()
  })

  it("keeps the banner's yellow no-worktree state under the mac bridge", async () => {
    macBridge()
    act(() => setFollowCmux(true))
    wrapWithCmux(<FollowingCmuxBanner />)
    act(() => emitCmuxFocus({ workspace_id: "W", path: "" }))
    await waitFor(() =>
      expect(document.querySelector("[data-following-cmux-banner][data-no-worktree]")).not.toBeNull())
  })
})
