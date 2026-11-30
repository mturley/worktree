# Detail page column scrollers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the worktree detail page, wide, both columns below the details card own their own scroll, leaving the page only the card's travel — so a gesture that scrolls the card away ends there instead of running on into the other column.

**Architecture:** Both `Grid.Col`s become fixed-height sticky boxes that scroll their own content (the pattern `HomePage` already uses). The page is then header + card + one column height, so its travel is the card's height. Each column's scroller is non-user-scrollable while the card is still visible *and* that column sits at its own top, which hands the gesture to the page; the existing `useScrolledPast` + `listFlipInset` answer "is the card visible", and a passive per-column scroll listener answers "am I at my top".

**Tech Stack:** React 19 + Mantine, Vitest + Testing Library (jsdom), TypeScript. Headless Chrome for the geometry probe.

**Spec:** `docs/superpowers/specs/2026-11-24-detail-page-column-scrollers-design.md`

## Global Constraints

- **Wide only.** `useIsWide()` gates all of it. Narrow keeps scrolling the document, because mobile browsers hide the address bar only when the page itself scrolls.
- No `wheel` listener and no `preventDefault`, ever. One **passive** `scroll` listener per column is allowed and required.
- `position: sticky` dies silently under any scrolling ancestor: every pinned block that lands inside a column scroller must re-base its offset to that scroller.
- Columns take a fixed `height`, not `max-height`: the page's travel must equal the card's height for *all* content, not just when a column happens to fill its cap.
- The diff drill-down (`?diff`) already owns its scroller and is out of scope.
- `headerHeight` is measured and changes at runtime (the header wraps; the cmux banner comes and goes).
- Run from `ui/`: tests `npm test -- <path>`, typecheck `npm run build`.

## Review Focus

- **Narrow viewport:** the document still scrolls, no column scroller, no re-based pins, `topInset` still `headerHeight`. Task 4 Step 1, Task 5 Step 1.
- **A column scrolled away from its top while the card is visible** must stay scrollable, or it is trapped with its content above the offset unreachable. Task 1 Step 1.
- **The card's height changing under a scrolled page** (its tab going from Code, which can be very tall, to Environment): maximum scroll shrinks, the browser clamps, the card reappears — and no column may be trapped. Task 1 Step 1.
- **Programmatic scrolling into a frozen column** (the Slack thread positioning itself on mount, `scrollIntoView` on a focused event) must still work: `overflow-y: hidden` is still a scroll container. Task 5 Step 1.
- **The diff drill-down** must keep its own scroller and gain no column styling. Task 4 Step 1.

---

### Task 1: `useColumnScrolls` — the freeze rule

**Files:**
- Create: `ui/src/hooks/useColumnScrolls.ts`
- Test: `ui/src/hooks/useColumnScrolls.test.tsx`

**Interfaces:**
- Consumes: nothing.
- Produces: `useColumnScrolls(el: HTMLElement | null, cardGone: boolean): boolean` — whether this column's scroller should be user-scrollable. True when the card has gone, **or** when the column is already scrolled away from its own top. Tracks the latter with one passive `scroll` listener on `el`. With `el` null it follows `cardGone` alone (nothing is scrolled yet).

- [ ] **Step 1: Write the failing tests**

`renderHook` from `@testing-library/react`. A real `div` as the element; set `scrollTop` by assigning it (jsdom allows it) and dispatch a `scroll` event with `fireEvent.scroll`.

```tsx
it("lets the column scroll once the card has gone", ...)
  // cardGone=true, scrollTop 0 -> expect(result.current).toBe(true)

it("holds the column still while the card is visible and it sits at its top", ...)
  // cardGone=false, scrollTop 0 -> expect(result.current).toBe(false)

it("keeps a column that is already scrolled away from its top scrollable", ...)
  // cardGone=false; el.scrollTop = 120; fireEvent.scroll(el)
  // -> expect(result.current).toBe(true)
  // This is the trap: the feed scrolled deep, the page scrolled back up, the
  // card returned. Frozen there, everything above the offset is unreachable.

it("holds it still again once it is scrolled back to its top", ...)
  // from scrolled: el.scrollTop = 0; fireEvent.scroll(el) -> false

it("holds it still when the card comes back under a scrolled page", ...)
  // cardGone=true at scrollTop 0, then rerender cardGone=false -> false
  // (the card's tab changed height, max scroll shrank, the card reappeared)

it("listens passively, and only to its own element", ...)
  // spy on el.addEventListener: expect a "scroll" listener whose options
  // carry passive: true. A non-passive listener is what this design forbids.

it("stops listening on unmount", ...)
  // spy on removeEventListener; unmount() -> "scroll" removed

it("follows the card alone with no element", ...)
  // el=null: cardGone=false -> false; cardGone=true -> true

it("re-listens when the element is replaced", ...)
  // rerender with a second div: the first has been unlistened, the second
  // listened, and its own scrollTop decides
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd ui && npm test -- src/hooks/useColumnScrolls.test.tsx`
Expected: FAIL — cannot resolve `./useColumnScrolls`.

- [ ] **Step 3: Implement `useColumnScrolls` in `ui/src/hooks/useColumnScrolls.ts`**

`useState` for "scrolled away from the top", one `useEffect` keyed on `[el]` that reads `el.scrollTop` immediately (so a remount or replacement starts from the truth, not from stale state) and subscribes `{ passive: true }`, returning the unsubscribe. The returned value is `cardGone || scrolledAway`.

Document why a passive listener is allowed here when this feature forbids a `wheel` handler: a `wheel` handler has to be non-passive and `preventDefault`, which makes the browser wait for JavaScript before it scrolls anything; this one only sets a boolean as `scrollTop` crosses 0.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd ui && npm test -- src/hooks/useColumnScrolls.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/hooks/useColumnScrolls.ts ui/src/hooks/useColumnScrolls.test.tsx
git commit --signoff -m "feat(ui): add useColumnScrolls, the per-column freeze rule"
```

---

### Task 2: Column geometry — fixed height, and a style for the feed column

**Files:**
- Modify: `ui/src/lib/stickyList.ts`
- Test: `ui/src/lib/stickyList.test.ts`

**Interfaces:**
- Consumes: `listScrollerStyle`, `listFlipInset` (already there, unchanged).
- Produces, in `lib/stickyList.ts`:
  - `columnHeightCss(headerHeight: number): string` — the shared CSS height both wide columns take, the current `maxHeight` expression (`calc(100dvh - (<offset>) - var(--mantine-spacing-md) / 2)`) now used as a fixed height.
  - `stickyFeedStyle(headerHeight: number, scrolls: boolean): CSSProperties` — the right-hand column: `position: sticky`, `top` at the shared offset, `height: columnHeightCss(headerHeight)`, and `overflowY` `auto`/`hidden` per `scrolls`. No `zIndex` (the list column deliberately sits above it) and no flex-item properties: this element IS the scroller.
  - `FEED_PIN_TOP = "calc(-1 * var(--grid-col-padding))"` and `FEED_PIN_COVER = "var(--grid-col-padding)"` — the offset and cover for blocks pinned inside that column, as `HomePage` already passes to `pinnedStyle`. Exported so the page and `ResourceDetailPane` cannot drift apart.
- `stickyListStyle` keeps its name and gains nothing; its `maxHeight` becomes `height`, via `columnHeightCss`.

- [ ] **Step 1: Write the failing tests**

In the existing `describe("stickyListStyle")` and a new `describe("stickyFeedStyle")`. Update the existing "ends the stuck column where the Grid row ends" test to read `height` rather than `maxHeight`, keeping its comment's reasoning and adding why fixed: a column that shrinks to its content makes the page's travel depend on the content, and the whole mechanism needs it to be the card's height.

```ts
it("takes a fixed height, so the page's travel never depends on the content", ...)
  // stickyListStyle(64).height === columnHeightCss(64)
  // and the same expression complements `top` exactly, as before

it("gives the feed column the same height and offset as the list column", ...)
  // stickyFeedStyle(64, true): top === stickyListStyle(64).top
  //                            height === columnHeightCss(64)

it("makes the feed column itself the scroller", ...)
  // stickyFeedStyle(64, true).overflowY === "auto"
  // stickyFeedStyle(64, false).overflowY === "hidden"

it("leaves the feed column below the list column", ...)
  // stickyFeedStyle(64, true).zIndex === undefined, since the list column's
  // dragged cards and tooltips must paint over it

it("pins inside the feed column against its own padding", ...)
  // FEED_PIN_TOP === "calc(-1 * var(--grid-col-padding))"
  // FEED_PIN_COVER === "var(--grid-col-padding)"
  // `top` inside a scroller is measured inside its padding; see pinnedStyle
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd ui && npm test -- src/lib/stickyList.test.ts`
Expected: FAIL — `stickyFeedStyle` / `columnHeightCss` are not functions, and `stickyListStyle(64).height` is undefined.

- [ ] **Step 3: Implement the three exports in `ui/src/lib/stickyList.ts`**

Reuse the file's existing `OFFSET` helper for `top` and the height, so the two cannot drift. Update the comments that still say `maxHeight`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd ui && npm test -- src/lib/stickyList.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/lib/stickyList.ts ui/src/lib/stickyList.test.ts
git commit --signoff -m "feat(ui): fixed-height columns and a scroller style for the feed column"
```

---

### Task 3: The geometry probe, in the repo

**Files:**
- Create: `ui/probes/detail-page-geometry.html`
- Create: `ui/probes/README.md`
- Modify: `docs/web-ui-architecture.md`

**Interfaces:**
- Consumes: the layout Task 2 and Task 4 build (it models them standalone; it does not import them).
- Produces: a page that prints `PASS`/`FAIL` per scenario and a non-trivial summary line, so a person changing this layout can check it in one command.

Start from the working copy at
`.superpowers/sdd/2026-11-23-list-scroll-chaining/geometry-probe.html` — it
already models the shell, the sticky header, Mantine's Grid margins, a card, a
banner and one sticky capped column.

- [ ] **Step 1: Extend it to the new model and make it assert**

Two changes to what it models: the right column becomes a second fixed-height sticky scroller (not a plain box), and both columns take `height` rather than `max-height`. Then, per scenario, assert and print:

```
travel needed (card bottom at rest - header bottom) === max scroll   -> PASS/FAIL
card bottom at max scroll === header bottom                          -> PASS/FAIL
listFlipInset's slack (header bottom + 8) is crossed BEFORE max scroll -> PASS/FAIL
```

Scenarios: card 120/300/900 × banner 0/48 × a long and a short list, plus one with the feed longer than its column (which must no longer make the page taller — that is the leak this whole change removes, and the probe is what proves it gone).

- [ ] **Step 2: Run it and read every line**

Run:
```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu \
  --window-size=1400,800 --dump-dom "file://$PWD/ui/probes/detail-page-geometry.html" \
  | sed -n '/^PROBE/,/<\/pre>/p' | sed 's/<[^>]*>//g'
```
Expected: every scenario PASS. A FAIL here means Task 2's height expression is wrong — fix that, not the probe.

- [ ] **Step 3: Write `ui/probes/README.md`**

What the probe is for (geometry no jsdom test can assert), the command above, and the rule that it is run by hand whenever the detail page's header, card, Grid or column heights change. Record that this arithmetic has been got wrong three times by reading instead of measuring.

- [ ] **Step 4: Document it in `docs/web-ui-architecture.md`**

One line beside the pinned-cards paragraph pointing at `ui/probes/`.

- [ ] **Step 5: Commit**

```bash
git add ui/probes/detail-page-geometry.html ui/probes/README.md docs/web-ui-architecture.md
git commit --signoff -m "test(ui): check the detail page's scroll geometry in a browser probe"
```

---

### Task 4: Both columns own their scroll

**Files:**
- Modify: `ui/src/pages/WorktreeDetailPage.tsx`
- Modify: `ui/src/components/ResourceDetailPane.tsx`
- Modify: `docs/web-ui-architecture.md`
- Test: `ui/src/pages/WorktreeDetailPage.test.tsx`

**Interfaces:**
- Consumes: `useColumnScrolls` (Task 1); `columnHeightCss`, `stickyFeedStyle`, `FEED_PIN_TOP`, `FEED_PIN_COVER` (Task 2); `useScrolledPast`, `listFlipInset`, `listScrollerStyle` (already there).
- Produces: `ResourceDetailPane`'s `stickyTop` prop widens from `number` to `number | string`, so the page can pass `FEED_PIN_TOP`. Its `topInset` stays `number` and becomes 0 inside a column scroller (Task 5 relies on both).

- [ ] **Step 1: Write the failing tests**

In `WorktreeDetailPage.test.tsx`, extending the `"list scroll order"` describe (it already stubs `IntersectionObserver` and drives the flip).

```tsx
it("gives the feed column its own scroller, wide", ...)
  // off Notes, card visible: the right Grid.Col's style has
  // overflowY "hidden" and a height, and position "sticky"

it("lets the feed column scroll once the card has gone", ...)
  // cardVisible(false) -> the right Grid.Col's overflowY is "auto"

it("pins the activity header against the feed column's own padding", ...)
  // [data-activity-header] style.top === "calc(-1 * var(--grid-col-padding))"

it("keeps a scrolled feed column scrollable when the card comes back", ...)
  // cardVisible(false); scroll the right column (scrollTop = 200, fire
  // scroll); cardVisible(true) -> its overflowY is still "auto", while the
  // list column, at its top, is "hidden"

it("gives the feed column its own scroller on the Notes tab too, with nothing to wait for", ...)
  // wide, Notes (the default): the right Grid.Col has the column height and
  // overflowY "auto" immediately — the card is inside the LEFT column there,
  // so there is nothing above the Grid and no flip to wait for. The page has
  // zero travel, which is HomePage's model.

it("leaves the narrow layout scrolling the document", ...)
  // setViewport("narrow"): no element has the column height, the activity
  // header is not pinned to the column padding, and no IntersectionObserver
  // was created

it("leaves the diff drill-down's own scroller alone", ...)
  // ?diff: the right Grid.Col is absent (DiffView replaces both columns)
  // and no observer was created
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd ui && npm test -- src/pages/WorktreeDetailPage.test.tsx -t "feed column"`
Expected: FAIL — the right `Grid.Col` has no style at all.

- [ ] **Step 3: Wire the columns in `ui/src/pages/WorktreeDetailPage.tsx`**

- Rename the existing `listScrolls` variable to `cardGone`: it is still
  `useScrolledPast(cardEl, listFlipInset(headerHeight), wide && !inColumn && !inDiff)`,
  but it now means "the card has gone" and feeds both columns rather than
  being one column's answer. `listScrolls`/`feedScrolls` below are the
  per-column answers.
- Two refs and two calls: `useColumnScrolls(listScrollerEl, cardGone)` and `useColumnScrolls(feedColEl, cardGone)`. Both hooks are called unconditionally.
- The left column: unchanged structure, its inner `Box` keeps `listScrollerStyle(listScrolls)`.
- The right column: `<Grid.Col span={split[1]} ref={setFeedColEl} data-tooltip-layer="content" style={wide ? stickyFeedStyle(headerHeight, feedScrolls) : undefined}>`.
- `headerStyle` (the activity header's pin) becomes `pinnedStyle(FEED_PIN_TOP, FEED_PIN_COVER)` when `wide && tall`, as `HomePage` does.
- `ResourceDetailPane` gets `stickyTop={pinCards ? FEED_PIN_TOP : undefined}` and `topInset={wide ? 0 : headerHeight}`.
- Update the two comments that say the right column is what the page scrolls, and the big comment at the top of the return: the document still scrolls, but wide it scrolls only the card, and narrow it scrolls everything. That comment is the one a later reader will trust, so it has to say which model applies when.

- [ ] **Step 4: Widen `stickyTop` in `ui/src/components/ResourceDetailPane.tsx`**

`number | string` on both the outer and inner prop types, and update the doc comments on `topInset`/`stickyTop` to say what each means in each model.

- [ ] **Step 5: Run the page's suite and the typecheck**

Run: `cd ui && npm test -- src/pages/WorktreeDetailPage.test.tsx && npm run build`
Expected: PASS, no TypeScript errors.

- [ ] **Step 6: Re-run the probe**

Run the Task 3 command. Expected: every scenario still PASS. The probe models the layout independently, so this catches a wiring change that breaks the identity.

- [ ] **Step 7: Document it in `docs/web-ui-architecture.md`**

Rewrite the scroll-model part of the pinned-cards paragraph: wide, the two columns are fixed-height sticky scrollers and the page's travel is the card's height; a column takes the wheel once the card has gone or once it is scrolled off its own top; narrow, the document scrolls as before. Name `useScrolledPast`, `useColumnScrolls`, `listFlipInset`, `stickyFeedStyle`.

- [ ] **Step 8: Commit**

```bash
git add ui/src/pages/WorktreeDetailPage.tsx ui/src/components/ResourceDetailPane.tsx \
        ui/src/pages/WorktreeDetailPage.test.tsx docs/web-ui-architecture.md
git commit --signoff -m "feat(ui): the detail page's columns own their own scroll, wide"
```

---

### Task 5: The Slack thread view inside a column scroller

**Files:**
- Create: `ui/src/lib/scrollParent.ts`
- Create: `ui/src/lib/scrollParent.test.ts`
- Modify: `ui/src/components/slack/ThreadView.tsx`
- Test: `ui/src/components/slack/ThreadView.test.tsx`

**Interfaces:**
- Consumes: `topInset` from `ResourceDetailPane` (Task 4), now 0 when wide.
- Produces: `scrollParent(el: Element | null): HTMLElement | null` in `lib/scrollParent.ts` — the nearest ancestor that scrolls its own content, or null when that is the document. Matches a computed `overflow-y` of `auto`, `scroll`, `overlay` **or `hidden`**: our own column is `hidden` while it is frozen, and a `hidden` box is still programmatically scrollable, which is exactly when the thread positions itself.

- [ ] **Step 1: Write the failing tests**

`scrollParent.test.ts`, with nested divs carrying inline `overflow-y`:

```ts
it("finds the nearest scrolling ancestor", ...)
it("sees a frozen column, which is hidden but still scrollable", ...)   // overflowY: "hidden"
it("ignores an ancestor that does not scroll", ...)                      // "visible"
it("returns null when the document is what scrolls", ...)
it("returns null for null", ...)
```

In `ThreadView.test.tsx`:

```tsx
it("places the unread divider a quarter down its own scrollport, not the window's", ...)
  // render inside a 400px-tall scrolling box with window.innerHeight 1000
  // and topInset 0; assert the divider's scrollMarginTop is 100 (400/4),
  // not 250. Set clientHeight via Object.defineProperty, as jsdom reports 0.

it("scrolls its own column AND the page to the top", ...)
  // click "Scroll to top": the scrolling ancestor's scrollTop is 0 and
  // window.scrollTo was called with top 0 — the resource card above the
  // thread has to come back, which is what the button is for

it("still measures the window when the document is what scrolls", ...)
  // narrow: no scrolling ancestor, topInset = headerHeight (say 100),
  // window.innerHeight 1000 -> scrollMarginTop is 100 + (1000-100)/4
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd ui && npm test -- src/lib/scrollParent.test.ts src/components/slack/ThreadView.test.tsx`
Expected: FAIL — `scrollParent` unresolved; the divider's margin is computed from `window.innerHeight`.

- [ ] **Step 3: Implement `scrollParent`**

Walk `parentElement` from `el`, testing `getComputedStyle(node).overflowY`. Stop at `document.body`/`documentElement` and return null for them: the document is the caller's "no scrolling ancestor" case.

- [ ] **Step 4: Use it in `ui/src/components/slack/ThreadView.tsx`**

- The divider's `scrollMarginTop`: the readable height becomes `(scroller?.clientHeight ?? window.innerHeight) - topInset`, so it is the scrollport's, not the window's. Keep the existing comment's reasoning about the quarter and `scroll-margin`; correct the sentence that says it depends on the window's height.
- `scrollToTop()`: scroll the scrolling ancestor to 0 **and** `window.scrollTo({ top: 0 })`. Keep the comment explaining that this restores the resource card, and say that two scrollers now have to move because the page's travel is only the card.
- Leave `scrollIntoView` and the `IntersectionObserver` alone: the first already moves whichever ancestors scroll, and the second is viewport-relative, which stays correct because the column fills the viewport below the header. Say so in a comment so a later reader does not "fix" them.

- [ ] **Step 5: Run both suites and the typecheck**

Run: `cd ui && npm test -- src/lib/scrollParent.test.ts src/components/slack/ThreadView.test.tsx && npm run build`
Expected: PASS, no TypeScript errors.

- [ ] **Step 6: Commit**

```bash
git add ui/src/lib/scrollParent.ts ui/src/lib/scrollParent.test.ts \
        ui/src/components/slack/ThreadView.tsx ui/src/components/slack/ThreadView.test.tsx
git commit --signoff -m "fix(ui): the thread view measures and scrolls its own scrollport"
```

---

### Task 6: Verify the whole thing

**Files:** none (verification only).

- [ ] **Step 1: Run the whole frontend suite**

Run: `cd ui && npm test`
Expected: PASS. Any pre-existing failure is reported by name, not glossed.

- [ ] **Step 2: Run the probe one last time**

The Task 3 command. Expected: every scenario PASS.

- [ ] **Step 3: Install from the branch and hand the by-hand check to the user**

Run: `NONINTERACTIVE=1 make install`, then report the four states for them to drive, wide:

1. Code tab, file list expanded: one gesture over the resource list scrolls the card away and **stops** — the activity feed must not scroll on.
2. Scroll the feed deep, move to the list, scroll up: the card returns and the feed must still be scrollable where it was, not frozen mid-way.
3. cmux tab on a big workspace: as 1, with a much taller card.
4. Notes tab: both columns scroll independently; nothing above them, so the page does not scroll.

No commit. Per `superpowers:verification-before-completion`, nothing is claimed that was not observed — states 1-4 are the user's to confirm.
