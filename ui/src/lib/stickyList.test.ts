import { describe, expect, it } from "vitest"
import { listFlipInset, listScrollerStyle, stickyListStyle } from "./stickyList"

describe("stickyListStyle", () => {
  it("sticks half a gutter below the header, where the column already rests", () => {
    // The shell's Stack puts a full `md` below the header, and Mantine's Grid
    // pulls its inner back up by half a gutter, so the column's resting top is
    // headerHeight + md/2. Sticking at bare headerHeight would leave that
    // half-gutter as scroll travel: the list would creep upwards for the first
    // few pixels of page scroll and eat the gap above its first element.
    expect(stickyListStyle(64).top).toBe("calc(64px + var(--mantine-spacing-md) / 2)")
  })

  it("ends the stuck column where the Grid row ends, not past it", () => {
    // maxHeight has to complement top exactly. Change one without the other
    // and the column either runs off the bottom of the screen or stops short
    // of it, and the list's own scrollbar goes with it. It stops a half
    // gutter short of the viewport's bottom because the Grid row does, at the
    // bottom of the page: any taller and sticky shoves the column up by the
    // difference as the page reaches its end.
    const { top, maxHeight } = stickyListStyle(64)
    // CSSProperties types these as string | number, so normalise before
    // comparing the two expressions against each other.
    const offset = String(top).replace(/^calc\(/, "").replace(/\)$/, "")
    expect(String(maxHeight)).toBe(`calc(100dvh - (${offset}) - var(--mantine-spacing-md) / 2)`)
  })

  it("tracks a header that changes height", () => {
    expect(stickyListStyle(120).top).toBe("calc(120px + var(--mantine-spacing-md) / 2)")
  })
})

describe("listFlipInset", () => {
  // Measured in Chrome, not reasoned about: the page's scroll travel and the
  // column's height cap are derived from the SAME offset, so they coincide
  // exactly rather than clearing each other. With V the viewport, C the card,
  // H the header and g the md gutter, the column's natural top is
  // H + C + 1.5g and its rest H + g/2 — so it needs C + g of travel — and the
  // document is H + C + 1.5g + (V - H - g) - g/2 + g = V + C + g tall, which
  // makes C + g every pixel of travel there is. The card's bottom therefore
  // comes to rest on EXACTLY the header's bottom edge and goes no further
  // (probed at several card heights: 100.00 against a header bottom of 100).
  //
  // So the inset has to sit BELOW the header's bottom edge. At exactly the
  // header height the two boxes are edge-adjacent, which an
  // IntersectionObserver reports as intersecting, zero area and all — the
  // list would never take the wheel back and would stay frozen at
  // `overflow-y: hidden`. Below it by nothing at all is decided by the
  // fractional part of a rounded measurement.
  it("sits below the header's bottom edge, where the card's bottom can reach it", () => {
    expect(listFlipInset(100)).toBeGreaterThan(100)
  })

  it("clears it by more than the header height's rounding", () => {
    expect(listFlipInset(100) - 100).toBeGreaterThan(1)
  })

  it("still shrinks the root, never grows it, with no header measured yet", () => {
    // The page's first paint, before the ResizeObserver has measured: the
    // inset must stay positive, since the page negates it into a rootMargin
    // and a positive margin would EXPAND the root.
    expect(listFlipInset(0)).toBeGreaterThan(0)
  })
})

describe("listScrollerStyle", () => {
  it("is user-scrollable only when the list owns the wheel", () => {
    expect(listScrollerStyle(true).overflowY).toBe("auto")
    expect(listScrollerStyle(false).overflowY).toBe("hidden")
  })

  it("reserves the scrollbar's gutter in both states", () => {
    // Or a platform with space-taking scrollbars shifts the list sideways as
    // the value flips.
    expect(listScrollerStyle(true).scrollbarGutter).toBe("stable")
    expect(listScrollerStyle(false).scrollbarGutter).toBe("stable")
  })
})
