import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { isMiniRoute, openFullUi, useMiniLocation } from "./miniMode"

describe("isMiniRoute", () => {
  it("matches only /mini", () => {
    expect(isMiniRoute("/mini")).toBe(true)
    expect(isMiniRoute("/")).toBe(false)
    expect(isMiniRoute("/minified")).toBe(false)
  })
})

describe("useMiniLocation", () => {
  const post = vi.fn()
  beforeEach(() => {
    post.mockClear()
    window.history.replaceState({}, "", "/mini")
    vi.stubGlobal("webkit", { messageHandlers: { worktree: { postMessage: post } } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it("keeps /mini query navigation in place", () => {
    const { result } = renderHook(() => useMiniLocation())
    result.current[1]("/mini?task=t1")
    expect(window.location.search).toContain("task=t1")
    expect(window.location.pathname).toBe("/mini")
    result.current[1]("/mini?home=%2Fx", { replace: true })
    expect(window.location.search).toContain("home=")
    expect(post).not.toHaveBeenCalled()
  })

  it("returns a stable navigate and tuple across rerenders", () => {
    const { result, rerender } = renderHook(() => useMiniLocation())
    const first = result.current
    rerender()
    expect(result.current[1]).toBe(first[1])
    expect(result.current).toBe(first)
  })

  it("opens other routes in the full UI and stays on /mini", () => {
    const { result } = renderHook(() => useMiniLocation())
    result.current[1]("/worktree/%2Fx?resource=pr:1")
    expect(window.location.pathname).toBe("/mini")
    expect(post).toHaveBeenCalledWith({
      type: "open",
      url: `${window.location.origin}/worktree/%2Fx?resource=pr:1`,
    })
  })

  it("falls back to window.open without the bridge", () => {
    vi.unstubAllGlobals()
    const open = vi.fn()
    vi.stubGlobal("open", open)
    const { result } = renderHook(() => useMiniLocation())
    result.current[1]("https://example.com/a")
    expect(open).toHaveBeenCalledWith("https://example.com/a", "_blank", "noopener")
  })
})

describe("openFullUi", () => {
  const post = vi.fn()
  const open = vi.fn()
  beforeEach(() => {
    post.mockClear()
    open.mockClear()
    vi.stubGlobal("open", open)
  })
  afterEach(() => vi.unstubAllGlobals())

  it("posts a server-origin path to the mac bridge", () => {
    vi.stubGlobal("webkit", { messageHandlers: { worktree: { postMessage: post } } })
    openFullUi("/worktree/x")
    expect(post).toHaveBeenCalledWith({ type: "open", url: `${window.location.origin}/worktree/x` })
    expect(open).not.toHaveBeenCalled()
  })

  it("opens a new tab when there is no mac bridge", () => {
    openFullUi("/worktree/x")
    expect(open).toHaveBeenCalledWith(`${window.location.origin}/worktree/x`, "_blank", "noopener")
  })

  it("never posts an external URL to the bridge, even under the mac bridge", () => {
    vi.stubGlobal("webkit", { messageHandlers: { worktree: { postMessage: post } } })
    openFullUi("https://github.com/o/r/pull/1")
    expect(post).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith("https://github.com/o/r/pull/1", "_blank", "noopener")
  })
})
