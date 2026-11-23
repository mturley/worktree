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
would freeze a list that the page cannot scroll past. With `V` the viewport
height, `C` the card's height and `g` the `md` gutter: the page must travel
`C + g`, and the document is at least `V + C + 1.5g` tall whenever the list
fills its capped box — so there is always `g/2` to spare. If the list does not
fill its box it does not overflow, and `hidden` is indistinguishable from
`auto`. A comment records this; it is geometry, not something a jsdom test can
assert.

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
