import { afterEach, beforeEach, describe, it, expect } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { useScrolledPast } from "./useScrolledPast"

describe("useScrolledPast", () => {
  // jsdom implements neither IntersectionObserver nor layout, so the observer
  // is stubbed and its callback driven by hand. One record per instance, in
  // creation order, so a test can assert on the newest.
  type Record = {
    cb: IntersectionObserverCallback
    options: IntersectionObserverInit | undefined
    observed: Element[]
    disconnected: boolean
  }
  let instances: Record[] = []
  const originalIO = window.IntersectionObserver

  beforeEach(() => {
    instances = []
    window.IntersectionObserver = class {
      rec: Record
      constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.rec = { cb, options, observed: [], disconnected: false }
        instances.push(this.rec)
      }
      observe(el: Element) {
        this.rec.observed.push(el)
      }
      disconnect() {
        this.rec.disconnected = true
      }
      unobserve() {}
      takeRecords() {
        return []
      }
    } as unknown as typeof IntersectionObserver
  })
  afterEach(() => {
    window.IntersectionObserver = originalIO
  })

  const newest = () => instances[instances.length - 1]

  /** Drives the newest observer's callback, as the browser would. */
  const report = (isIntersecting: boolean) => {
    const rec = newest()
    act(() => {
      rec.cb(
        [{ isIntersecting, target: rec.observed[0] } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
    })
  }

  const div = () => document.createElement("div")

  it("is false while the element is still intersecting the inset root", () => {
    const { result } = renderHook(() => useScrolledPast(div(), 50, true))
    report(true)
    expect(result.current).toBe(false)
  })

  it("is true once the element stops intersecting", () => {
    const { result } = renderHook(() => useScrolledPast(div(), 50, true))
    report(true)
    report(false)
    expect(result.current).toBe(true)
  })

  it("shrinks the root's top edge to the inset", () => {
    renderHook(() => useScrolledPast(div(), 50, true))
    expect(newest().options?.rootMargin).toBe("-50px 0px 0px 0px")
    expect(newest().options?.threshold).toBe(0)
  })

  it("rebuilds the observer when the inset changes", () => {
    const el = div()
    const { rerender } = renderHook(({ inset }: { inset: number }) => useScrolledPast(el, inset, true), {
      initialProps: { inset: 50 },
    })
    const first = newest()
    rerender({ inset: 80 })
    expect(newest()).not.toBe(first)
    expect(newest().options?.rootMargin).toBe("-80px 0px 0px 0px")
    expect(first.disconnected).toBe(true)
  })

  it("observes a replaced element and drops the old one", () => {
    const one = div()
    const two = div()
    const { rerender } = renderHook(({ el }: { el: HTMLElement }) => useScrolledPast(el, 50, true), {
      initialProps: { el: one },
    })
    const first = newest()
    expect(first.observed).toEqual([one])
    rerender({ el: two })
    expect(newest().observed).toEqual([two])
    expect(first.disconnected).toBe(true)
  })

  it("is true when disabled, and observes nothing", () => {
    const { result } = renderHook(() => useScrolledPast(div(), 50, false))
    expect(result.current).toBe(true)
    expect(instances).toHaveLength(0)
  })

  it("is true with no element, and observes nothing", () => {
    const { result } = renderHook(() => useScrolledPast(null, 50, true))
    expect(result.current).toBe(true)
    expect(instances).toHaveLength(0)
  })

  it("is true when the browser has no IntersectionObserver", () => {
    // Deliberately not a frozen caller: the hook's false is what takes
    // scrolling away, so a browser without the observer must never see it.
    delete (window as { IntersectionObserver?: unknown }).IntersectionObserver
    const { result } = renderHook(() => useScrolledPast(div(), 50, true))
    expect(result.current).toBe(true)
  })

  it("reads the newest record when a callback carries several", () => {
    // Records arrive oldest first, so taking the first would apply a stale
    // crossing and drop the one that just happened.
    const el = div()
    const { result } = renderHook(() => useScrolledPast(el, 50, true))
    const rec = newest()
    act(() => {
      rec.cb(
        [
          { isIntersecting: true, target: el } as unknown as IntersectionObserverEntry,
          { isIntersecting: false, target: el } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      )
    })
    expect(result.current).toBe(true)
  })

  it("goes back to true when it stops being enabled", () => {
    const el = div()
    const { result, rerender } = renderHook(
      ({ on }: { on: boolean }) => useScrolledPast(el, 50, on),
      { initialProps: { on: true } },
    )
    report(true)
    expect(result.current).toBe(false)
    rerender({ on: false })
    expect(result.current).toBe(true)
  })

  it("disconnects on unmount", () => {
    const { unmount } = renderHook(() => useScrolledPast(div(), 50, true))
    const rec = newest()
    unmount()
    expect(rec.disconnected).toBe(true)
  })
})
