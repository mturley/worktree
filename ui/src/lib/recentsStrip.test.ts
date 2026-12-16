import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { act, cleanup, renderHook } from "@testing-library/react"
import { setRecentsStripChrome, useRecentsStripChrome } from "./recentsStrip"

beforeEach(() => setRecentsStripChrome({ shown: false, height: 0 }))
afterEach(cleanup)

describe("the recents strip's published chrome", () => {
  it("starts hidden and hands on what the strip publishes", () => {
    const { result } = renderHook(() => useRecentsStripChrome())
    expect(result.current).toEqual({ shown: false, height: 0 })
    act(() => setRecentsStripChrome({ shown: true, height: 36 }))
    expect(result.current).toEqual({ shown: true, height: 36 })
  })

  it("does not re-render for a publish that says the same thing", () => {
    let renders = 0
    renderHook(() => {
      renders++
      return useRecentsStripChrome()
    })
    const once = renders
    // The strip remeasures on every resize of itself, so an unchanged pair
    // must not reach the page: it would remeasure its own header for nothing.
    act(() => setRecentsStripChrome({ shown: false, height: 0 }))
    expect(renders).toBe(once)
    act(() => setRecentsStripChrome({ shown: true, height: 36 }))
    expect(renders).toBeGreaterThan(once)
  })

  it("stops listening when the reader unmounts", () => {
    let renders = 0
    const { unmount } = renderHook(() => {
      renders++
      return useRecentsStripChrome()
    })
    unmount()
    const after = renders
    act(() => setRecentsStripChrome({ shown: true, height: 36 }))
    expect(renders).toBe(after)
  })
})
