import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { act, cleanup, render } from "@testing-library/react"
import { Router } from "wouter"
import { useHomeLocation } from "../lib/useHomeLocation"
import { clearRecents, readRecents } from "../lib/recents"
import { useRecentsRouter } from "./useRecentsRouter"

function Host() {
  useRecentsRouter()
  return null
}

const mount = () =>
  render(
    <Router hook={useHomeLocation}>
      <Host />
    </Router>,
  )

const paths = () => readRecents().map((e) => e.path)

describe("useRecentsRouter", () => {
  beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    clearRecents()
    window.history.replaceState(null, "", "/")
  })
  afterEach(() => cleanup())

  it("records a visit for the location it mounts at", () => {
    window.history.replaceState(null, "", "/worktree/%2Fwt%2Fa")
    mount()
    expect(paths()).toEqual(["/wt/a"])
  })

  it("records a visit on a pushState navigation", () => {
    mount()
    act(() => window.history.pushState(null, "", "/worktree/%2Fwt%2Fb"))
    expect(paths()).toEqual(["/wt/b"])
  })

  it("records a visit on popstate, so WebKit back/forward lands in the strip", () => {
    window.history.replaceState(null, "", "/worktree/%2Fwt%2Fa")
    mount()
    act(() => window.history.pushState(null, "", "/"))
    act(() => {
      window.history.replaceState(null, "", "/worktree/%2Fwt%2Fc")
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    expect(paths()).toContain("/wt/c")
  })

  it("records nothing on the home page", () => {
    mount()
    expect(paths()).toEqual([])
  })

  it("records nothing on a non-worktree route", () => {
    window.history.replaceState(null, "", "/settings")
    mount()
    expect(paths()).toEqual([])
  })

  it("records nothing twice for the same worktree when only the query changes", () => {
    window.history.replaceState(null, "", "/worktree/%2Fwt%2Fa")
    mount()
    act(() => window.history.pushState(null, "", "/worktree/%2Fwt%2Fb"))
    const before = readRecents().find((e) => e.path === "/wt/b")!.visitedAt
    act(() => window.history.pushState(null, "", "/worktree/%2Fwt%2Fb?tab=code"))
    expect(readRecents().find((e) => e.path === "/wt/b")!.visitedAt).toBe(before)
    expect(paths().filter((p) => p === "/wt/b")).toHaveLength(1)
  })
})
