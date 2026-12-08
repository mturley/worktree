import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { act, cleanup, render } from "@testing-library/react"
import { Router } from "wouter"
import { useHomeLocation } from "../lib/useHomeLocation"
import { useMacNavigateHook } from "./useMacNavigateHook"

function Host() {
  useMacNavigateHook()
  return null
}

const mount = () =>
  render(
    <Router hook={useHomeLocation}>
      <Host />
    </Router>,
  )

beforeEach(() => {
  window.sessionStorage.clear()
  window.history.replaceState({}, "", "/")
})
afterEach(() => {
  cleanup()
})

describe("useMacNavigateHook", () => {
  it("installs the hook while mounted and removes it on unmount", () => {
    expect(window.__worktreeNavigate).toBeUndefined()
    const { unmount } = mount()
    expect(typeof window.__worktreeNavigate).toBe("function")
    unmount()
    expect("__worktreeNavigate" in window).toBe(false)
  })

  it("navigates through the router, so the home param is kept", () => {
    window.history.replaceState({}, "", "/worktree/%2Fhome%2Fa?home=%2Fhome%2Fa")
    mount()
    let result: boolean | undefined
    act(() => {
      result = window.__worktreeNavigate?.("/worktree/b")
    })
    expect(result).toBe(true)
    expect(window.location.pathname).toBe("/worktree/b")
    expect(new URLSearchParams(window.location.search).get("home")).toBe("/home/a")
  })

  it("pushes a history entry rather than replacing one", () => {
    mount()
    const before = window.history.length
    act(() => {
      window.__worktreeNavigate?.("/worktree/a")
    })
    expect(window.history.length).toBe(before + 1)
    act(() => {
      window.__worktreeNavigate?.("/worktree/b")
    })
    expect(window.history.length).toBe(before + 2)
  })

  it("does not reload the page", () => {
    mount()
    const marker = window.document.documentElement
    act(() => {
      window.__worktreeNavigate?.("/worktree/a")
    })
    expect(window.document.documentElement).toBe(marker)
    expect(window.location.pathname).toBe("/worktree/a")
  })
})
