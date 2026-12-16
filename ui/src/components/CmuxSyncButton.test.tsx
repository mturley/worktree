import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { act, render, cleanup, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MantineProvider } from "@mantine/core"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { CmuxSyncButton } from "./CmuxSyncButton"
import { emitCmuxFocus } from "../lib/cmuxFocusBus"
import { setFollowCmux, FOLLOW_CMUX_KEY } from "../hooks/useFollowCmux"
import { api } from "../api/client"
import type { CmuxResponse } from "../api/types"

// Its own file, as the banner it replaced had: the page-load case needs a bus
// that has seen nothing yet, and the bus is module state.

const A = "/wt/repo/a"
const pageOf = (p: string) => `/worktree/${encodeURIComponent(p)}`
const scratch = { workspace_id: "W2", path: "", title: "notes-scratch", color: "#7048E8" }
const IN_CMUX: CmuxResponse = { available: true }

const wrap = (cmux: CmuxResponse = IN_CMUX, at = pageOf(A)) => {
  vi.spyOn(api, "cmux").mockResolvedValue(cmux)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(["cmux"], cmux)
  const loc = memoryLocation({ path: at, record: true })
  return render(
    <MantineProvider>
      <QueryClientProvider client={qc}>
        <Router hook={loc.hook}><CmuxSyncButton /></Router>
      </QueryClientProvider>
    </MantineProvider>,
  )
}

const icon = () => document.querySelector("[data-cmux-sync]") as HTMLElement | null
const hover = async () => {
  await userEvent.hover(icon()!)
  return (await screen.findByText(/cmux/i, { selector: "[data-cmux-sync-text]" })).textContent!
    .replace(/\s+/g, " ")
    .trim()
}

beforeEach(() => {
  vi.restoreAllMocks()
  window.sessionStorage.clear()
})
afterEach(() => {
  cleanup()
  act(() => setFollowCmux(false))
})

describe("CmuxSyncButton", () => {
  it("toggles syncing on and opens cmux's current worktree", async () => {
    const focused = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: A })
    wrap()
    await userEvent.click(icon()!)
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
    // Handed to CmuxFollower as an ordinary focus change, as the old toggle did.
    await waitFor(() => expect(focused).toHaveBeenCalledTimes(1))
  })

  it("toggles syncing off again without asking cmux anything", async () => {
    act(() => setFollowCmux(true))
    const focused = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: A })
    wrap()
    await userEvent.click(icon()!)
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("false")
    expect(focused).not.toHaveBeenCalled()
  })

  it("says what it is for while syncing is off", async () => {
    wrap()
    expect(icon()).toBeTruthy()
    expect(await hover()).toBe(
      "Sync with cmux: switching workspaces there opens their worktrees here, and opening a worktree here switches cmux to it.",
    )
  })

  it("says what it is doing while syncing is on", async () => {
    act(() => setFollowCmux(true))
    wrap()
    act(() => emitCmuxFocus({ workspace_id: "W1", path: A, title: "a", color: "" }))
    expect(await hover()).toBe(
      "Synced with cmux: switching workspaces there opens their worktrees here, and opening a worktree here switches cmux to it.",
    )
  })

  it("is hidden when the server is not running in cmux", () => {
    wrap({ available: false })
    expect(icon()).toBeNull()
  })

  // Syncing is in sessionStorage and survives a reload, so an icon that
  // vanished with cmux would leave no way to turn off something still on.
  it("stays while syncing is on even after cmux has gone away", () => {
    act(() => setFollowCmux(true))
    wrap({ available: false })
    expect(icon()).toBeTruthy()
  })
})

describe("CmuxSyncButton, no worktree", () => {
  beforeEach(() => act(() => setFollowCmux(true)))

  it("turns yellow and names a workspace with no worktree", async () => {
    wrap()
    act(() => emitCmuxFocus(scratch))
    expect(icon()?.dataset.noWorktree).toBe("true")
    expect(await hover()).toBe("Synced with cmux: notes-scratch has no worktree, staying on ⎇a.")
  })

  it("says it is staying here on the home page", async () => {
    wrap(IN_CMUX, "/")
    act(() => emitCmuxFocus(scratch))
    expect(await hover()).toBe("Synced with cmux: notes-scratch has no worktree, staying here.")
  })

  it("goes back to normal when cmux lands on a worktree's workspace", () => {
    wrap()
    act(() => emitCmuxFocus(scratch))
    act(() => emitCmuxFocus({ workspace_id: "W1", path: A, title: "a", color: "" }))
    expect(icon()?.dataset.noWorktree).toBeUndefined()
  })

  it("stays normal for an empty message (cmux unavailable)", () => {
    wrap()
    act(() => emitCmuxFocus({ workspace_id: "", path: "", title: "", color: "" }))
    expect(icon()?.dataset.noWorktree).toBeUndefined()
  })

  it("is not yellow while syncing is off, whatever cmux is on", () => {
    act(() => setFollowCmux(false))
    wrap()
    act(() => emitCmuxFocus(scratch))
    expect(icon()?.dataset.noWorktree).toBeUndefined()
  })
})
