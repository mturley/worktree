import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { useMacFollowBridge } from "./useMacFollowBridge"
import { setFollowCmux } from "./useFollowCmux"
import { onCmuxFocus } from "../lib/cmuxFocusBus"
import { api } from "../api/client"

const wrapperFor = (available: boolean) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(["cmux"], { available })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  return { qc, wrapper }
}

const bridge = () => {
  const post = vi.fn()
  vi.stubGlobal("webkit", { messageHandlers: { worktree: { postMessage: post } } })
  return post
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
})
afterEach(() => {
  act(() => setFollowCmux(false))
  vi.unstubAllGlobals()
})

describe("useMacFollowBridge", () => {
  it("reports available and following on mount, not only on change", () => {
    const post = bridge()
    const { wrapper } = wrapperFor(true)
    renderHook(() => useMacFollowBridge(), { wrapper })
    expect(post).toHaveBeenLastCalledWith({ type: "cmuxFollow", available: true, following: false })
  })

  it("reports again when following changes", async () => {
    const post = bridge()
    const { wrapper } = wrapperFor(true)
    renderHook(() => useMacFollowBridge(), { wrapper })
    act(() => setFollowCmux(true))
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith({ type: "cmuxFollow", available: true, following: true }))
  })

  it("reports again when cmux availability changes", async () => {
    const post = bridge()
    const { qc, wrapper } = wrapperFor(true)
    renderHook(() => useMacFollowBridge(), { wrapper })
    act(() => { qc.setQueryData(["cmux"], { available: false }) })
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith({ type: "cmuxFollow", available: false, following: false }))
  })

  it("installs a setter that turns following on and off", async () => {
    const post = bridge()
    const { wrapper } = wrapperFor(true)
    renderHook(() => useMacFollowBridge(), { wrapper })
    act(() => { window.__worktreeSetFollowCmux?.(true) })
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith({ type: "cmuxFollow", available: true, following: true }))
    act(() => { window.__worktreeSetFollowCmux?.(false) })
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith({ type: "cmuxFollow", available: true, following: false }))
  })

  // The toolbar toggle must land the page where cmux already is, exactly as
  // clicking CmuxSyncButton does: without this the app's toggle turned
  // syncing on and then sat still until cmux's next workspace switch.
  it("asks cmux where it is when the setter turns following on", async () => {
    const focused = vi.spyOn(api, "cmuxFocused").mockResolvedValue({ workspace_id: "W1", path: "/wt/repo/a" })
    const seen = vi.fn()
    const off = onCmuxFocus(seen)
    bridge()
    const { wrapper } = wrapperFor(true)
    renderHook(() => useMacFollowBridge(), { wrapper })
    act(() => { window.__worktreeSetFollowCmux?.(true) })
    await waitFor(() => expect(seen).toHaveBeenCalledWith({ workspace_id: "W1", path: "/wt/repo/a" }))
    expect(focused).toHaveBeenCalledTimes(1)
    // Turning it off asks nothing: there is nowhere to catch up to.
    act(() => { window.__worktreeSetFollowCmux?.(false) })
    expect(focused).toHaveBeenCalledTimes(1)
    off()
  })

  it("deletes the setter on unmount", () => {
    bridge()
    const { wrapper } = wrapperFor(true)
    const { unmount } = renderHook(() => useMacFollowBridge(), { wrapper })
    expect(typeof window.__worktreeSetFollowCmux).toBe("function")
    unmount()
    expect("__worktreeSetFollowCmux" in window).toBe(false)
  })

  // Only the setter's absence is observable here: postToMac swallows a
  // missing handler, so "did not post" cannot be asserted without a handler
  // to spy on - and installing one would make hasMacBridge() true. The
  // posting path is covered by the tests above, which do install one.
  it("installs no setter without the mac bridge", () => {
    vi.stubGlobal("webkit", { messageHandlers: { worktree: {} } })
    const { wrapper } = wrapperFor(true)
    renderHook(() => useMacFollowBridge(), { wrapper })
    expect("__worktreeSetFollowCmux" in window).toBe(false)
  })
})
