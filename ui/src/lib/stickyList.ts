import type { CSSProperties } from "react"

/**
 * The gap between the page header and the sticky resource list.
 *
 * The shell's `Stack gap="md"` puts a full `md` below the header, and Mantine's
 * `Grid` then pulls its inner row back up by half a gutter
 * (`--grid-margin: calc(var(--grid-gutter) / -2)`), so the list column's
 * border box comes to rest half a gutter below the header rather than flush
 * against it. Both values below are expressed against that same offset.
 *
 * Getting this wrong is not a crash, it is a creep: sticking at the bare
 * header height leaves the difference as scroll travel, so the list slides
 * upwards for the first few pixels of page scroll and swallows the whitespace
 * above its first element before coming to rest.
 */
const OFFSET = (headerHeight: number) => `(${headerHeight}px + var(--mantine-spacing-md) / 2)`

/**
 * The height both wide columns take, so the page's scroll travel is the
 * details card's height and nothing else.
 *
 * A FIXED height, not a cap: a column that shrank to its content would make
 * the page's travel depend on how much content there is, and the detail
 * page's whole scroll model needs that travel to be the card's height for all
 * content (see `2026-11-24-detail-page-column-scrollers-design.md`). A short
 * list therefore leaves space below it, as the home page's columns do.
 *
 * It is the viewport less the column's own resting offset, less the half
 * gutter by which the Grid row stops short of the page's bottom (the shell's
 * md padding, less the row's own -md/2 margin). A column as tall as the full
 * remaining viewport overran the row at the very bottom of the page, and
 * sticky then shoved it up by that much.
 */
export function columnHeightCss(headerHeight: number): string {
  return `calc(100dvh - ${OFFSET(headerHeight)} - var(--mantine-spacing-md) / 2)`
}

/**
 * The right-hand (activity / selected resource) column, which IS its own
 * scroller — unlike the list column, whose `Grid.Col` holds an inner
 * scroller box because it also carries the tooltip layer.
 *
 * `scrolls` is whether the wheel over it belongs to this column rather than
 * to the page; see `listScrollerStyle`, which says what `hidden` buys and
 * what it costs. As on the list column, `position: sticky` is insurance
 * rather than the mechanism — see `stickyListStyle`. No `zIndex`: the list column carries one so its dragged
 * cards and tooltips paint over this column, and matching it here would
 * break that.
 */
export function stickyFeedStyle(headerHeight: number, scrolls: boolean): CSSProperties {
  return {
    position: "sticky",
    top: `calc${OFFSET(headerHeight)}`,
    height: columnHeightCss(headerHeight),
    overflowY: scrolls ? "auto" : "hidden",
    scrollbarGutter: "stable",
  }
}

/**
 * Where a block pinned INSIDE the feed column pins, and the cover it paints
 * over its own gap.
 *
 * `top` inside a scrolling element is measured inside that element's
 * padding, so pinning flush with the column's top edge means passing the
 * column's padding negated — see `pinnedStyle`. Exported so the page and
 * `ResourceDetailPane` cannot drift apart on it. A block whose own gap is
 * something else (the resource tab bar's md gap to the card above it) keeps
 * its own cover and takes only `FEED_PIN_TOP`.
 */
export const FEED_PIN_TOP = "calc(-1 * var(--grid-col-padding))"
export const FEED_PIN_COVER = "var(--grid-col-padding)"

/**
 * Positions the resource list column beside the feed column.
 *
 * `alignSelf` is load-bearing: a Grid column stretches to the row's height
 * by default, which would make it as tall as the Grid and leave `top`
 * nothing to do.
 *
 * `position: sticky` here is insurance, NOT what holds the column in place —
 * a debugger should know which. Both columns are the same fixed height as the
 * Grid row, so the sticky box is exactly as tall as its containing block and
 * has zero travel to give. What puts the column at `top` is the travel
 * identity: the page runs out of scroll exactly as the card goes, measured in
 * ui/probes/. Sticky only earns its keep if something ever lands below the
 * Grid and makes the row taller than a column.
 */
export function stickyListStyle(headerHeight: number): CSSProperties {
  const offset = OFFSET(headerHeight)
  return {
    position: "sticky",
    top: `calc${offset}`,
    // Above the flowing column beside it: card internals carry small
    // z-indexes of their own (Mantine's SegmentedControl uses 2) and would
    // otherwise paint over this list's dragged card and tooltips.
    zIndex: 3,
    alignSelf: "flex-start",
    height: columnHeightCss(headerHeight),
    // The column does not scroll itself: listScrollerStyle's box inside
    // it does. Being sticky, the column is a stacking context, and the list's
    // tooltips must open inside it (between the list's cards and the pinned
    // notes card) without being clipped by the scroller's overflow — see
    // the page's tooltip target.
    display: "flex",
    flexDirection: "column",
  }
}

/**
 * How far down from the top of the viewport the list column asks about the
 * details card, in px, given the page header's measured height.
 *
 * A little BELOW the header's bottom edge, and that is load-bearing. The
 * page's scroll travel and this column's height cap are derived from the same
 * offset, so they coincide exactly instead of clearing each other: with `V`
 * the viewport, `C` the card, `H` the header and `g` the md gutter, the
 * column's rest position is `C + g` of scroll away and the document is
 * `V + C + g` tall — so `C + g` is every pixel of travel there is. The card's
 * bottom therefore comes to rest on exactly `H` and goes no further
 * (measured in Chrome at several card heights: 100.00 against a header bottom
 * of 100).
 *
 * So asking at `H` itself is asking about two edge-adjacent boxes, which an
 * IntersectionObserver reports as INTERSECTING, zero area and all: the list
 * would never take the wheel back, and would sit frozen at
 * `overflow-y: hidden` for as long as the list outgrew its box and the feed
 * beside it was no taller. Asking ABOVE `H` is worse still — the card's
 * bottom never gets there at all. Hence the slack below it, which also
 * swallows `headerHeight`'s rounding, since otherwise the fractional part of
 * a measurement decides whether the list can be scrolled. The cost is that
 * the flip lands with the card's last few px still below the header, and
 * `FLIP_SLACK` of the page's travel is left for the other column to spend.
 */
const FLIP_SLACK = 8

export function listFlipInset(headerHeight: number): number {
  return headerHeight + FLIP_SLACK
}

/**
 * The resource list column's own scroller, filling what stickyListStyle's
 * column leaves: it scrolls only when the list is longer than the screen.
 *
 * `scrolls` is whether the wheel over it belongs to the LIST rather than to
 * the page. False gives it `overflow-y: hidden`, which is not user-scrollable
 * — so the browser hands the wheel to the nearest scrollable ancestor, the
 * page, exactly as if this column were plain content. That is how the list
 * column waits for the details card above it to scroll away before taking
 * the wheel, without a wheel listener (see the page's `useScrolledPast`).
 *
 * `hidden` is still a scroll container programmatically, so `scrollTop` and
 * `scrollIntoView` keep working while it is off, and the list's scroll
 * position survives the flip. (Drag auto-scroll does NOT: dnd-kit looks for
 * `auto|scroll|overlay` in the computed overflow. It is off in this list
 * anyway — ResourceList passes `autoScroll={false}`.) One consequence of
 * keeping the position: the page can be scrolled back up by routes that
 * never touch the list — the wheel over the other column, the keyboard, a
 * programmatic `scrollIntoView` — and the list is then frozen part-way down
 * rather than at its top until the page comes back down. That is the same
 * state it was already in, not a new one.
 *
 * `scrollbarGutter` is set in both states so a platform with space-taking
 * scrollbars does not shift the list sideways as the value flips. Unverified
 * on such a platform: macOS overlay scrollbars make all three combinations
 * measure the same.
 */
export function listScrollerStyle(scrolls: boolean): CSSProperties {
  return {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: scrolls ? "auto" : "hidden",
    scrollbarGutter: "stable",
  }
}

/**
 * Pins a block — a card, a tab bar, an activity header — `top` from the top
 * of its scroller, so what follows it scrolls beneath.
 *
 * `cover` is the gap above the block's natural position, which it is pulled
 * up over and re-padded by (as the page header does), so nothing scrolling
 * beneath shows through that strip once pinned. Opaque for the same reason.
 * Below the header's z-index (app chrome), above the feed's own small ones.
 *
 * Inside a scrolling element (rather than the page), `top` is measured
 * inside that element's padding, not from its edge; pass the padding,
 * negated, to pin flush with the edge.
 */
export function pinnedStyle(top: string | number, cover: string): CSSProperties {
  return {
    position: "sticky",
    top,
    zIndex: "calc(var(--mantine-z-index-app) - 1)",
    marginTop: `calc(-1 * ${cover})`,
    paddingTop: cover,
    background: "var(--mantine-color-body)",
  }
}
