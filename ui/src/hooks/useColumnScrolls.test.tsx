import { afterEach, describe, it, expect, vi } from "vitest"
import { fireEvent, renderHook } from "@testing-library/react"
import { useColumnScrolls } from "./useColumnScrolls"

describe("useColumnScrolls", () => {
  const div = () => document.createElement("div")
  /** Puts the element at `top` and tells the hook, as the browser would. */
  const scrollTo = (el: HTMLElement, top: number) => {
    el.scrollTop = top
    fireEvent.scroll(el)
  }

  afterEach(() => vi.restoreAllMocks())

  it("lets the column scroll once the card has gone", () => {
    const { result } = renderHook(() => useColumnScrolls(div(), true))
    expect(result.current).toBe(true)
  })

  it("holds the column still while the card is visible and it sits at its top", () => {
    const { result } = renderHook(() => useColumnScrolls(div(), false))
    expect(result.current).toBe(false)
  })

  it("keeps a column that is already scrolled away from its top scrollable", () => {
    // The trap this clause exists for: the feed is scrolled deep, the page is
    // scrolled back up, the card returns. Frozen there, everything above the
    // column's current offset is unreachable.
    const el = div()
    const { result } = renderHook(() => useColumnScrolls(el, false))
    scrollTo(el, 120)
    expect(result.current).toBe(true)
  })

  it("holds it still again once it is scrolled back to its top", () => {
    const el = div()
    const { result } = renderHook(() => useColumnScrolls(el, false))
    scrollTo(el, 120)
    scrollTo(el, 0)
    expect(result.current).toBe(false)
  })

  it("holds it still when the card comes back under a scrolled page", () => {
    // The card's tab changed height (Code, which can be very tall, to
    // Environment): maximum scroll shrank, the browser clamped, the card
    // reappeared. At its own top, the column goes back to handing over.
    const el = div()
    const { result, rerender } = renderHook(({ gone }: { gone: boolean }) => useColumnScrolls(el, gone), {
      initialProps: { gone: true },
    })
    expect(result.current).toBe(true)
    rerender({ gone: false })
    expect(result.current).toBe(false)
  })

  it("listens passively, and only to its own element", () => {
    // A non-passive listener is what this design forbids: it makes the
    // browser wait for JavaScript before it scrolls anything.
    const el = div()
    const add = vi.spyOn(el, "addEventListener")
    renderHook(() => useColumnScrolls(el, false))
    const call = add.mock.calls.find(([type]) => type === "scroll")
    expect(call).toBeDefined()
    expect(call![2]).toMatchObject({ passive: true })
  })

  it("stops listening on unmount", () => {
    const el = div()
    const remove = vi.spyOn(el, "removeEventListener")
    const { unmount } = renderHook(() => useColumnScrolls(el, false))
    unmount()
    expect(remove.mock.calls.some(([type]) => type === "scroll")).toBe(true)
  })

  it("follows the card alone with no element", () => {
    const off = renderHook(() => useColumnScrolls(null, false))
    expect(off.result.current).toBe(false)
    const on = renderHook(() => useColumnScrolls(null, true))
    expect(on.result.current).toBe(true)
  })

  it("re-listens when the element is replaced", () => {
    const one = div()
    const two = div()
    one.scrollTop = 120
    const { result, rerender } = renderHook(({ el }: { el: HTMLElement }) => useColumnScrolls(el, false), {
      initialProps: { el: one },
    })
    // Read on subscribe, not only on the next event: the replacement's own
    // position decides, and it may never fire a scroll event.
    expect(result.current).toBe(true)
    rerender({ el: two })
    expect(result.current).toBe(false)
  })
})
