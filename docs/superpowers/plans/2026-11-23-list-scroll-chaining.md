# Resource list scroll chaining Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the worktree detail page, wide and off the details card's Notes tab, a wheel over the resource list scrolls the page until the card has gone under the header, and only then scrolls the list.

**Architecture:** An `IntersectionObserver` on the details card yields one boolean — "the card's bottom has passed above the header's bottom". The list column's scroller is `overflow-y: hidden` while it is false, which is not user-scrollable, so the browser hands the wheel to the page; `overflow-y: auto` once it is true. No scroll or wheel listener, no `preventDefault`, all scrolling native.

**Tech Stack:** React 19 + Mantine, Vitest + Testing Library (jsdom), TypeScript.

**Spec:** `docs/superpowers/specs/2026-11-23-list-scroll-chaining-design.md`

## Global Constraints

- Work in Safari (macOS and iOS) as well as Chrome: no `@container scroll-state()`.
- No `wheel` listener, no scroll listener, no `preventDefault`, no per-frame work.
- No ancestor of the page content may gain an `overflow` value: `position: sticky` dies silently under one.
- `headerHeight` is measured and changes at runtime; anything keyed to it must update.
- Run from `ui/`: tests `npm test -- <path>`, typecheck `npm run build`.

## Review Focus

- **`IntersectionObserver` missing** (old browser, jsdom): must fall back to a scrollable list, never a frozen one. Task 1, Step 1.
- **Disabled** (Notes tab, narrow, diff drill-down): the scroller keeps plain `overflow-y: auto`. Task 2, Step 1.
- **`topInset` changes** (the header wraps, or a card tab changes its height): the observer must be rebuilt with the new `rootMargin`, not left with a stale one. Task 1, Step 1.
- **The observed element is swapped** (Notes → Code remounts the card): the new element must be observed and the old one dropped. Task 1, Step 1.
- **Unmount:** the observer is disconnected, so no callback lands after unmount. Task 1, Step 1.

---

### Task 1: `useScrolledPast`

**Files:**
- Create: `ui/src/hooks/useScrolledPast.ts`
- Test: `ui/src/hooks/useScrolledPast.test.tsx`

**Interfaces:**
- Produces: `useScrolledPast(el: HTMLElement | null, topInset: number, enabled: boolean): boolean` — whether `el`'s bottom edge has scrolled up past `topInset` from the top of the viewport. Returns `true` whenever there is nothing to wait for: `enabled` is false, `el` is null, or the browser has no `IntersectionObserver`. `true` is the fail-safe direction, since the caller uses `false` to take scrolling away from an element.

- [ ] **Step 1: Write the failing tests**

Stub `IntersectionObserver` as `ThreadView.test.tsx` already does (capture each instance's callback, element and `rootMargin`; restore the original in `afterEach`), and drive the callback inside `act`. `renderHook` from `@testing-library/react`.

```tsx
it("is false while the element is still intersecting the inset root", ...)
  // renderHook with enabled=true, a real div, topInset=50
  // fire the observer callback with isIntersecting: true
  // expect(result.current).toBe(false)

it("is true once the element stops intersecting", ...)
  // fire with isIntersecting: false -> expect(result.current).toBe(true)

it("shrinks the root's top edge to the inset", ...)
  // expect(observed[0].options.rootMargin).toBe("-50px 0px 0px 0px")
  // and threshold 0

it("rebuilds the observer when the inset changes", ...)
  // rerender with topInset=80
  // expect the newest observer's rootMargin to be "-80px 0px 0px 0px"
  // expect the first observer to have been disconnected

it("observes a replaced element and drops the old one", ...)
  // rerender with a second div
  // expect the newest observer to observe the second div
  // expect the first observer to have been disconnected

it("is true when disabled, and observes nothing", ...)
  // enabled=false -> expect(result.current).toBe(true), observed.length === 0

it("is true with no element", ...)
  // el=null -> expect(result.current).toBe(true), observed.length === 0

it("is true when the browser has no IntersectionObserver", ...)
  // delete the global for this test -> expect(result.current).toBe(true)

it("disconnects on unmount", ...)
  // unmount() -> expect the observer to have been disconnected
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd ui && npm test -- src/hooks/useScrolledPast.test.tsx`
Expected: FAIL — cannot resolve `./useScrolledPast`.

- [ ] **Step 3: Implement `useScrolledPast` in `ui/src/hooks/useScrolledPast.ts`**

`useState` seeded `true`; one `useEffect` keyed on `[el, topInset, enabled]` that sets `true` and returns early when there is nothing to observe, else observes `el` with `{ rootMargin: \`-${topInset}px 0px 0px 0px\`, threshold: 0 }` and sets `!entry.isIntersecting`, disconnecting on cleanup.

Document *why* the fallback is `true`: `false` takes user scrolling away from the caller's element, so a browser without the observer, or a disabled hook, must never produce it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd ui && npm test -- src/hooks/useScrolledPast.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ui/src/hooks/useScrolledPast.ts ui/src/hooks/useScrolledPast.test.tsx
git commit --signoff -m "feat(ui): add useScrolledPast, an observer for an element clearing a top inset"
```

---

### Task 2: The list scroller yields to the page until the card has gone

**Files:**
- Modify: `ui/src/lib/stickyList.ts` (replace `STICKY_LIST_SCROLLER` with `listScrollerStyle`)
- Modify: `ui/src/pages/WorktreeDetailPage.tsx` (the card above the Grid, ~line 894; the scroller, ~line 633)
- Modify: `docs/web-ui-architecture.md`
- Test: `ui/src/pages/WorktreeDetailPage.test.tsx`

**Interfaces:**
- Consumes: `useScrolledPast` from Task 1.
- Produces: `listScrollerStyle(scrolls: boolean): CSSProperties` in `lib/stickyList.ts` — the resource list column's scroller: `flex: "1 1 auto"`, `minHeight: 0`, `scrollbarGutter: "stable"`, and `overflowY` `"auto"` when `scrolls`, `"hidden"` when not. `scrollbarGutter` in both states so a platform with space-taking scrollbars does not shift the list sideways as the value flips.

- [ ] **Step 1: Write the failing tests**

In `WorktreeDetailPage.test.tsx`, in the "pinned cards" describe (which already has `setViewport`, and whose sibling test uses `data-testid="list-scroller"`). Stub `IntersectionObserver` the same way as Task 1 and drive its callback.

```tsx
it("gives the wheel to the page while the details card is still visible", ...)
  // setViewport("wide"); click the "Environment" tab (card off Notes, in the page flow)
  // fire the observer callback with isIntersecting: true
  // expect(screen.getByTestId("list-scroller").style.overflowY).toBe("hidden")

it("scrolls the list once the card has gone under the header", ...)
  // same, then isIntersecting: false
  // expect(...overflowY).toBe("auto")

it("keeps the list scrollable on the Notes tab, where the card is pinned in the column", ...)
  // setViewport("wide"), Notes tab (the default)
  // expect(...overflowY).toBe("auto")
  // expect no observer to have been created

it("observes the card against the measured header height", ...)
  // off Notes: expect the newest observer's rootMargin to start with "-" and
  // end with "px 0px 0px 0px", and its target to contain the card's tab list
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd ui && npm test -- src/pages/WorktreeDetailPage.test.tsx -t "wheel"`
Expected: FAIL — `overflowY` is `auto` while the card is visible.

- [ ] **Step 3: Add `listScrollerStyle` to `ui/src/lib/stickyList.ts`**

Replace the `STICKY_LIST_SCROLLER` constant with the function in the Interfaces block, keeping and extending its doc comment: say that `hidden` is not user-scrollable, so the wheel goes to the page, while remaining programmatically scrollable (`scrollIntoView`, drag auto-scroll) and keeping its `scrollTop` across the flip. Update the two references to the old name in that file's other comments.

- [ ] **Step 4: Wire it up in `ui/src/pages/WorktreeDetailPage.tsx`**

- Wrap the off-Notes card render (`{!inDiff && !inColumn && card}`) in a `<Box>` holding a `setCardEl` state ref. It is already a `Stack` child, so a plain wrapper adds no layout.
- `const listScrolls = useScrolledPast(cardEl, headerHeight, wide && !inColumn && !inDiff)`, called unconditionally.
- The scroller becomes `style={listScrollerStyle(listScrolls)}`, keeping its `onScroll` and `data-testid`.

Comment, at the scroller, why this exists: the column's height cap ignores the card above it, so while the card is on screen the scroller's bottom is below the fold; handing the wheel to the page until the card has gone makes both columns consume a downward wheel in the same order. Record the reachability argument from the spec — the page always has `g/2` more travel than the `C + g` it needs — so a later reader does not fear a frozen list.

- [ ] **Step 5: Run the page's whole suite and the typecheck**

Run: `cd ui && npm test -- src/pages/WorktreeDetailPage.test.tsx && npm run build`
Expected: PASS, and no TypeScript errors.

- [ ] **Step 6: Document it**

In `docs/web-ui-architecture.md`, beside the `useIsTall()` / pinned-cards paragraph: off the Notes tab the resource list column yields a downward wheel to the page until the details card has scrolled under the header (`useScrolledPast` + `listScrollerStyle`), so both columns scroll in the same order; on Notes the card is inside the column and the list scrolls at once.

- [ ] **Step 7: Commit**

```bash
git add ui/src/lib/stickyList.ts ui/src/pages/WorktreeDetailPage.tsx ui/src/pages/WorktreeDetailPage.test.tsx docs/web-ui-architecture.md
git commit --signoff -m "feat(ui): the resource list yields the wheel to the page until the card has gone"
```

---

### Task 3: Confirm it in the browser

**Files:** none (verification only).

- [ ] **Step 1: Run the whole frontend suite**

Run: `cd ui && npm test`
Expected: PASS.

- [ ] **Step 2: Check the four states by hand**

Ask the user to drive it, or drive it with the browser tooling available, at a wide window on `/worktree/<path>`:

1. Code tab with the file list expanded: a wheel over the resource list scrolls the page, the card goes under the header, then the list scrolls.
2. The same wheel-up: the list to its top, then the page back down to the card.
3. cmux tab on a workspace with many tabs: the same, with a much taller card.
4. Notes tab: the list scrolls immediately, card pinned in the column as before.

- [ ] **Step 3: Report what the four states did**

No commit. Evidence goes in the summary; per `superpowers:verification-before-completion`, nothing is claimed that was not observed.
