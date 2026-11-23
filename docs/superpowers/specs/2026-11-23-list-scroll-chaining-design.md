# Resource list scroll chaining — design

## Intent

On the worktree detail page, wide, with the details card off its Notes tab,
the resource list column and the page scroll in the wrong order. A wheel over
the right-hand column scrolls the *page*: the full-width details card scrolls
away, the Activity header pins, and the feed then scrolls under it. A wheel
over the resource list instead scrolls the list *in place*, leaving the card
where it is.

Two things are wrong with that. The order is inconsistent between the two
columns, and — because the column's height cap ignores the card above it — the
scroller's bottom sits roughly the card's height *below the fold*, so the box
being scrolled is partly off-screen. With the Code tab's file list expanded or
a cmux workspace with many tabs, the card is tall and the visible part of the
list gets small.

Wanted: a wheel over the resource list scrolls the page until the column
reaches its pinned rest position, and only then scrolls the list. Stated in
terms of what the user sees: **while any part of the details card is still
visible, the wheel scrolls the page; once the card has gone under the header,
the list scrolls.**

## Goals

- The resource list column and the right-hand column consume a downward wheel
  in the same order: page first, to the pinned rest position, then the column.
- Scrolling back up is the mirror image: the list to its top, then the page.
- The resource list stays pinned once stuck, as it does today.

## Non-goals

- The Notes tab. There the card is *inside* the list column's scroller,
  pinned at its top (`inColumn`), and the column already starts at its rest
  position, so there is nothing to scroll past. No change, and nothing bound.
- Narrow viewports (no side column, hence no scroller) and the diff
  drill-down (replaces both columns).
- The home page. Its wide columns are each exactly viewport-high, so the page
  itself does not scroll.
- Touch dragging and keyboard scrolling get no special handling; they inherit
  whatever the chosen mechanism gives them.

## Anti-goals

- **No `wheel` listener.** A `wheel` handler that redirects scrolling has to
  be non-passive and call `preventDefault`, which makes the browser wait for
  JavaScript before it scrolls anything. That is a jank source on the one
  interaction this change is about.
- No per-scroll JavaScript of any kind: no scroll listener, no measuring in a
  scroll handler, no work per frame.
- No layout shift at the moment the behavior changes over.

## Constraints

- Must work in Safari (macOS and iOS) as well as Chrome. That rules out
  `@container scroll-state(stuck: top)`, the pure-CSS answer, which only
  Chrome ships. Worth revisiting when Safari has it: it would delete the
  observer below.
- The page, not an element, scrolls: no ancestor of this may set an
  `overflow` value, or `position: sticky` dies silently. See the long comment
  at the top of `WorktreeDetailPage`'s return.
- `headerHeight` is measured, not constant (the header wraps, and its height
  differs per card tab), so anything keyed to it must update when it changes.

## Approaches

1. **`wheel` listener that redirects the delta to the window** until the
   column reaches its rest position. Straightforward, exact, and works for
   every input device that produces wheel events. Rejected: it requires a
   non-passive `preventDefault` on the scroller, the anti-goal above.

2. **Switch the scroller's `overflow-y` on a "card still visible" boolean, and
   get that boolean from an `IntersectionObserver`.** *Chosen.* While any of
   the card is visible the scroller is `overflow-y: hidden`, which is not
   user-scrollable, so the browser hands the wheel to the nearest scrollable
   ancestor — the page — exactly as if the column were plain content. Once the
   card is gone it is `overflow-y: auto` and the list scrolls, with native
   chaining to the page at either end. All scrolling stays native; the only
   JavaScript is one observer callback per crossing.

3. **Drop the sticky column off the Notes tab** — let the left column flow
   with the page like the right one, with no inner scroller at all. Zero
   JavaScript, and trivially "both sides behave the same". Rejected because it
   gives up the pinned resource list, which is the point of the column.

## How it works

`stuck` is true when the details card's bottom edge has passed above the
header's bottom edge.

That is the same condition as "the column has reached its rest position",
because the column's rest position is `headerHeight + md/2` and its natural
top is the card's bottom plus `md/2`. It is also the condition a reader would
describe without any arithmetic: the card is out of sight.

- An `IntersectionObserver` on the card, `threshold: 0` and
  `rootMargin: "-{headerHeight}px 0px 0px 0px"`, which shrinks the root's top
  edge down to the header's bottom. `isIntersecting` is then "some of the card
  is still below the header" — i.e. not stuck.
- The scroller gets `overflow-y: auto` when stuck and `overflow-y: hidden`
  when not. `scrollbar-gutter: stable` on it in both states, so a platform
  with classic (space-taking) scrollbars does not shift the list sideways as
  the value flips.
- Observed only while the card is in the page flow above the Grid: wide, off
  Notes, not in the diff drill-down. Otherwise the scroller keeps today's
  plain `overflow-y: auto` and nothing is observed.

Deliberate consequences:

- While unstuck the list is clipped at the scroller's bottom, which is below
  the fold — so the clipping is not visible, and the list runs off the bottom
  of the screen exactly as the right-hand column's content does.
- `overflow-y: hidden` is still a scroll container programmatically, so
  `scrollTop`, `scrollIntoView` and drag-to-reorder auto-scroll keep working
  while unstuck, and the list's scroll position survives the flip.

**Reachability.** The rest position must always be reachable, or `hidden`
would freeze a list that the page cannot scroll past. There is **no margin at
all**: the column's height cap and its rest position are derived from the same
offset, so they coincide exactly. With `V` the viewport, `C` the card, `H` the
header and `g` the `md` gutter, the column's natural top is
`T0 = H + C + 1.5g` and its rest `H + g/2`, so it needs `C + g` of travel; the
document is `T0 + (V - H - g) - g/2 + g = V + C + g` tall, so `C + g` is also
every pixel of travel there is. **The card's bottom comes to rest on exactly
`H` and goes no further.** Measured in headless Chrome against Mantine's real
Grid CSS, at card heights 120/300/900 and a 713px viewport: `doc` matched
`V + C + g` to the pixel, and the card's bottom at maximum scroll was
`100.00` against a header bottom of `100`.

That makes the obvious condition — "is the card above the header's bottom
edge" — the wrong one twice over. At exactly `H` the two boxes are
edge-adjacent, which an IntersectionObserver reports as *intersecting*, zero
area and all (§"intersect or are edge-adjacent"), so the list would never take
the wheel back: `overflow-y: hidden` forever, whenever the list outgrows its
box and the feed beside it is no taller. That is a reachable configuration
(many resources and a quiet feed, the unread filter on, watchers off, a short
selected resource). And *above* `H` is worse, since the card's bottom never
gets there at all.

So the question is asked a fixed `8px` BELOW the header's bottom edge:
`listFlipInset(headerHeight) = headerHeight + 8`. Probed at the same card
heights, that crosses 8px of page scroll before the end rather than never. The
slack also swallows `headerHeight`'s rounding, which would otherwise decide
the same question by its fractional part. Its costs: the flip lands with the
card's last few px still showing below the header, and 8px of the page's
travel is left for the other column to spend.

A list that does not fill its box does not overflow, and `hidden` is then
indistinguishable from `auto`.

Both earlier drafts of this section were wrong, in opposite directions, and
this is the one claim in the design that no jsdom test can check — hence the
browser probe. The first claimed `V + C + 1.5g` with `g/2` to spare, having
taken the Grid inner's negative margin as applying to the top only, and
shipped a list that could not be scrolled at all. The second subtracted the
slack instead of adding it, which never flips. The geometry is now pinned by
`listFlipInset`'s tests, which carry the arithmetic and the measurements in
comments.

## What's left to the builder

- Where the `stuck` boolean lives (a small hook beside the page, or in the
  page). A hook is my suggestion, since `headerHeight` and the card ref are
  both already there and a hook keeps the observer's lifecycle out of the
  page body.
- jsdom implements neither `IntersectionObserver` nor layout, so the tests
  stub the observer and drive the callback, as `ThreadView.test.tsx` already
  does. What is worth asserting is the wiring: `overflow-y` follows the
  boolean, the observer is created only off the Notes tab, and its
  `rootMargin` follows the measured header height.
