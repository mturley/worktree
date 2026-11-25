# Worktree detail page: the columns own their scroll

> **ABANDONED — built, tried in use, reverted.** Kept as the record of an
> approach that worked and was still wrong.
>
> It was implemented in full (`2026-11-25-detail-page-column-scrollers.md`),
> reviewed, and installed. It did what this document says: the page's travel
> became the card's height, so a gesture ended at the card instead of running
> on into the activity feed. Measured, tested, no Critical findings.
>
> The user then tried it and preferred what it removed. The inertia carrying
> into the activity feed — the complaint this whole document is a response
> to — turned out to be fine, and a gesture that stops dead at the card's end
> felt worse than one that keeps going. Reverted in favour of the model in
> `2026-11-23-list-scroll-chaining-design.md`, which ships.
>
> **What to take from it if this is ever reopened.** The diagnosis in "Intent"
> still holds: a browser latches a gesture to the scroller it starts on, and
> nothing re-targets it mid-inertia. So "the page scrolls the card away, then
> the column scrolls" is always TWO gestures, and the only question is what
> the first gesture's leftover inertia does. This document's answer was
> "nothing, it hits a boundary"; in use, "it scrolls the feed" reads better.
> A one-gesture answer needs the list to scroll immediately, which means
> giving up the ordering — approach 2 below, which is where to start.
>
> The non-goal "One-gesture scrolling" was the live risk, and it is what sank
> this: stated, accepted, and still not what was wanted once it was under the
> user's hands.

## Intent

The resource list column now waits for the details card to scroll away before
it takes the wheel (`2026-11-23-list-scroll-chaining-design.md`). The ordering
is right, but the gesture is wrong: a browser **latches** a wheel or touch
gesture to the scroller it started on. A downward wheel over the resource list
starts on the page, slides the card under the header — and then, still latched
to the page, keeps going, so the rest of the inertia scrolls the *activity
feed* in the other column. Only once the gesture dies can the list be
scrolled.

The feed moves because the page is the feed's scroll container, and the page is
tall because the feed is long. So the page has travel left over after the card
has gone.

Wanted: when the card has gone, the page has nothing left to give, so the
gesture ends there instead of running into the feed. That means **the two
columns below the card own their own scroll, and the page's only job is the
card.**

## Goals

- A gesture over either column spends itself on the card and then stops. It
  never scrolls the other column's content.
- Once the card has gone, each column scrolls independently, under the cursor.
- Scrolling up from a column's top brings the card back (native chaining).
- The narrow layout is untouched.

## Non-goals

- **One-gesture scrolling.** It is out of reach: while the card is on screen
  the gesture must belong to the page, and no mechanism re-targets a latched
  gesture. The user still begins a second gesture to scroll a column. What
  this change buys is that the second gesture is the only one that moves a
  column, and the first one ends at a boundary instead of somewhere
  surprising. The user chose this with that limit stated.
- The diff drill-down (`?diff`), which already owns its scroller.
- The home page, which already works this way.

## Anti-goals

- No `wheel` listener and no `preventDefault`, ever: that is what makes the
  browser wait for JavaScript before scrolling. The flip stays an
  `IntersectionObserver`. One **passive** scroll listener per column is
  allowed, and needed — see "Which column waits for the card".
- **The narrow layout must keep scrolling the document.** Mobile browsers hide
  the address bar only when the page itself scrolls, which is why this page
  stopped owning the viewport in the first place. The long comment at the top
  of `WorktreeDetailPage`'s return says so, and it stays true: this change is
  wide-only, and `useIsWide()` is what gates it.
- No new scroll model for the diff drill-down.

## Constraints

- `position: sticky` dies silently under any scrolling ancestor. Every pinned
  block that moves inside a column scroller must have its offset re-based to
  that scroller rather than the page.
- The page's remaining travel must equal the card's height closely enough that
  the page bottoms out as the card goes. Too much and the inertia still leaks;
  too little and the card cannot leave.
- Must hold for a header whose height changes at runtime (it wraps, and the
  cmux banner comes and goes).

## Approaches

1. **Both columns become viewport-high scrollers; the page keeps only the
   card's travel.** *Chosen.* `HomePage` already does exactly this, with the
   column-height arithmetic worked out in a comment, so this is applying an
   existing pattern rather than inventing one. The detail page is also already
   shaped for it: `ResourceDetailPane` takes `stickyTop`/`topInset` as
   parameters, and `isStuck` is documented as working "whichever element
   scrolls (a home column, the window)".

2. **The list column scrolls at once, in a box sized to where it actually
   sits.** Keeps `overflow-y: auto` always and computes the column's height
   from its current top rather than its pinned rest position, so the box ends
   at the fold. One gesture, no handoff, no latching — but the card no longer
   scrolls away when working in the list, so the ordering is asymmetric again.
   Rejected by the user, who wants the ordering.

3. **Leave it as shipped.** Rejected: the inertia leaking into the feed is the
   complaint.

## Design

### The scroll model, wide

```
page (scrolls, travel = the card's height)
├── header            sticky, top: 0
├── details card      in flow; the page's only scrollable content
└── Grid
    ├── left column   sticky; own scroller, viewport-high
    └── right column  sticky; own scroller, viewport-high
```

Both columns are `position: sticky` at the same offset they use today, both
capped to the same height, and both are scrollers. The page is then
`header + card + oneColumnHeight`, so its travel is the card's height: as the
card goes under the header, the page reaches its end and the gesture stops.

**The app-level banners are self-cancelling, measured.** `UpdateBanner` and
`HomeWorktreeBanner` (`App.tsx`) render above the page's `Stack`, in normal
flow and outside the measured header, so they add their height to the
document — but they push the *card* down by the same amount, so the travel the
card needs grows identically. Probed at banner heights 0/48/96 and card
heights 300/900: travel needed and maximum scroll stayed equal to the pixel
(364/364, 964/964, 412/412), and the card's bottom still came to rest on
exactly the header's bottom edge. No banner measurement, and no second
ResizeObserver, is needed. (Noted because it is the first thing that looks
like a hole in this model, and the probe is how to answer it rather than
algebra.)

The exact column height follows `HomePage`'s derivation (its own `md`/`sm`
paddings, against the Grid row's `-md/2` margins), and it is **verified with
the geometry probe**, not reasoned about: the probe at
`.superpowers/sdd/2026-11-23-list-scroll-chaining/geometry-probe.html` already
models this page's shell, sticky header and Mantine Grid, and it is what
caught both earlier errors in this arithmetic.

### Which column waits for the card

Both. Each column's scroller is non-user-scrollable until the card has gone,
exactly as the list's is today, so a gesture over either one spends itself on
the card first. That is the symmetry the user asked for; today the right
column gets it for free by being the page.

**But only while that column sits at its own top:**

```
frozen = the card is still visible AND this column's scrollTop is 0
```

Without the second clause a column can be trapped. Scroll the feed deep, move
the cursor to the list, scroll up: the page scrolls up, the card comes back,
the flip goes false, and the feed is frozen part-way down with everything
above its current offset unreachable until the page is scrolled down again.
The same happens when the card's height changes under a scrolled page
(switching its tab from Code, which can be very tall, to Environment: maximum
scroll shrinks, the browser clamps, the card reappears), and it would catch
the Slack thread view positioning itself on mount while the card is still on
screen. The previous draft of this document claimed this change made that
state *rarer*; for the right column it makes it reachable where it was not,
which is the opposite.

The second clause needs each column's live scroll position, which is **one
passive scroll listener per column** — on the element, not the window, doing
nothing but setting a boolean as `scrollTop` crosses 0. This is a deliberate,
user-approved exception to this feature's "no scroll listeners" anti-goal,
which was aimed at a non-passive `wheel` handler calling `preventDefault` and
so making the browser wait for JavaScript before it scrolls anything. A
passive element listener is a different cost, and the left column already
carries one (`onListScroll`, for the notes card's tooltip layering).

Rejected alternative: reading `scrollTop` only inside the
`IntersectionObserver` callback, which needs no listener but is right only
most of the time — a column scrolled back to its own top while the card is
still visible would keep scrolling itself instead of handing the wheel to the
page, which is the original complaint in miniature.

- `useScrolledPast(cardEl, listFlipInset(headerHeight), wide && !inColumn && !inDiff)`
  stays as the single source of the flip, and now feeds both columns.
- `listScrollerStyle(scrolls)` becomes the shared column scroller style (a
  rename is the builder's call). `listFlipInset`'s slack stays load-bearing
  and for the same reason: the card's bottom comes to rest on exactly the
  header's bottom edge, and an IntersectionObserver calls edge-adjacent boxes
  intersecting.

### On the Notes tab

The same model, with the flip disabled. On Notes the card lives inside the
left column, so there is nothing above the Grid, the page has **zero** travel,
and both columns are plain `auto` — which is precisely `HomePage`. Two scroll
models on one page, switched by a tab, is the alternative, and it is worse to
hold in your head and worse to test.

My call, not the user's; it changes the Notes tab, which no one complained
about. The behaviour there should be indistinguishable, since a page with no
travel scrolls no differently from one that never scrolled.

### Which element scrolls, per column

Named here because the pinned offsets follow from it, and being a column's
padding out is exactly the "creep" `stickyList.ts`'s `OFFSET` comment warns
about:

- **Right column: the `Grid.Col` itself**, as `HomePage` does it. Its pinned
  blocks therefore pin at `calc(-1 * var(--grid-col-padding))`, the negated
  padding, since `top` inside a scroller is measured inside its padding.
- **Left column: unchanged** — the sticky `Grid.Col` keeps its inner scroller
  `Box`, because the column also holds the absolutely-positioned tooltip
  layer that must not be clipped by the scroller's overflow. Its pinned
  blocks keep pinning at `0`.

So `listScrollerStyle`'s `flex: 1 1 auto; minHeight: 0` is literal only for
the left column's inner box; the right column needs the height and overflow
without the flex item properties. Whether that is one helper with a variant
or two is the builder's call.

### Pinned blocks move with their column

Everything pinned inside the right column re-bases from the page to that
scroller: offsets become `0` (plus the scroller's own padding, the trick
`pinnedStyle` already documents) instead of `headerHeight`.

- `ResourceDetailPane`'s `stickyTop` and `topInset`.
- The worktree's activity header with its filters.
- The tasks panel keeps scrolling away above them, now inside the column.

`useTooltipLayer` needs no change: it listens for scroll in the capture phase
specifically so inner scrollers are seen, and `isStuck` measures rather than
observes.

### The Slack thread view

`ThreadView` is the one component with a real assumption that the window
scrolls, at `scrollToTop()` → `window.scrollTo({ top: 0 })`, which would
scroll the page rather than the thread. Its other scroll work is already
agnostic: `scrollIntoView` moves whichever ancestors scroll, and its
`IntersectionObserver` is viewport-relative, which stays correct because the
column fills the viewport below the header.

Two decisions here, both mine:

**`topInset` keeps one meaning: the sticky inset inside the scrollport.** It
is currently overloaded — `ThreadView` also uses it as "the band above the
readable area", deriving `window.innerHeight - topInset` to place the unread
divider a quarter of the way down. Re-based to a column inset that second use
breaks, since the window is taller than the scrollport. So `ThreadView`
measures its own scrollport's height instead of deriving it from the window,
which is correct in both models and removes the overload rather than adding a
prop. `WorktreeDetailPage` passes the column inset when wide and keeps
passing `headerHeight` narrow, where the page IS the scrollport.

**"Scroll to top" keeps its documented purpose**, which is "the top of the
page, not just the first message: the resource card and everything else above
the thread come back into view". So it scrolls its own scroller to the top
*and* the page to the top, rather than scrolling the start sentinel into
view — the sentinel sits below the pane's header and tab bar, which would
satisfy the label while dropping the intent. The button stays.

### Where the arithmetic is pinned

jsdom has no layout, so none of this geometry can be asserted in the test
suite; the previous design handled that by keeping the arithmetic in
`listFlipInset`'s comments and unit tests, with the browser probe as a
one-off. That probe has now caught three errors in this same arithmetic (two
of mine, one apparent), so it stops being scratch: it moves into the repo,
gains the second column and the banner case, and the identity it checks —
travel needed == maximum scroll, and the card's bottom coming to rest on the
header's bottom edge — is named in its output. The pure helpers keep their
unit tests; the probe is what a person runs when they change the layout.

## What's left to the builder

- The column height expression, and whether the two columns share one style
  helper or take a variant each (see "Which element scrolls"). Verify with the
  probe, not by reading.
- Where the probe lives in the repo and how it is invoked.
- Whether `listScrollerStyle` and `STICKY_LIST_SCROLLER`'s successor get
  renamed now that both columns use them.
- Whether the right column's scroller wants `scrollbar-gutter: stable` too
  (the left one has it, unverified on platforms with space-taking scrollbars —
  a deferred minor from the previous review).
- Two minors are still deferred from the previous review and are NOT part of
  this change: the unverified `scrollbar-gutter`, and the page suite's no-op
  `disconnect()` stub. The third — a column left frozen part-way down — is no
  longer deferred: it is fixed here by the `scrollTop === 0` clause.
