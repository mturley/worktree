import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { useMacFollowBridge } from "./useMacFollowBridge"
import { setFollowCmux } from "./useFollowCmux"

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

  it("deletes the setter on unmount", () => {
    bridge()
    const { wrapper } = wrapperFor(true)
    const { unmount } = renderHook(() => useMacFollowBridge(), { wrapper })
    expect(typeof window.__worktreeSetFollowCmux).toBe("function")
    unmount()
    expect("__worktreeSetFollowCmux" in window).toBe(false)
  })

  it("does nothing at all without the mac bridge", () => {
    const post = vi.fn()
    const { wrapper } = wrapperFor(true)
    renderHook(() => useMacFollowBridge(), { wrapper })
    expect(post).not.toHaveBeenCalled()
    expect("__worktreeSetFollowCmux" in window).toBe(false)
  })
})
