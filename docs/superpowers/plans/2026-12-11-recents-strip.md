# The recents strip — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A strip of recently-visited worktrees, where a worktree's place is its own and navigation focuses an entry rather than repurposing one.

**Architecture:** Entirely page-side. A store holds per-window recency in `sessionStorage` and a global pin set in `localStorage`. An effect **observes the location** (mount, `popstate`, `pushState`) and records a visit — so notification clicks, WebKit back/forward, deep links and the app's steer all land in the strip with no Swift change and no call-site rewrites. An entry is a worktree path, never a location.

**Tech Stack:** React/TypeScript, Mantine, wouter, vitest.

**Spec:** `docs/superpowers/specs/2026-12-10-recents-strip-design.md` — read it; it records four decisions of Mike's and five of mine, with their costs.

## Global Constraints

- **An entry is a worktree path. The incoming navigation target always wins.** Returning to an entry lands on the bare worktree page. No per-entry page state, ever — that is what lets entries unmount.
- **Routing observes the location; it never wraps `navigate`.** Wrapping would miss `browserNotify.ts`'s module-level `navigate`, WebKit back/forward, ⌘[, trackpad swipe, the `noHook` → `window.load` fallback, deep links and reloads.
- **Everything that lands on a worktree records a visit** — a click, a cmux-driven switch, a steer, a notification click. Mike's decision, against my recommendation.
- **Pins live in `localStorage` (global); recency lives in `sessionStorage` (per window).** A cmux pane restore is a new JS context and wipes `sessionStorage`; pins must survive it.
- Cap **8 unpinned**; pinned are exempt and sort ahead; Home is always first and neither closable nor unpinnable; eviction takes the **least-recently-visited unpinned** entry.
- **The strip hides entirely when fewer than two worktree entries exist**, and the detail header's back link returns in that state.
- No change to the mac app. No change to `internal/webui/tabs.go` notification targeting.
- Commits `--signoff`; never `git add -A` or `git add .`.

## Review Focus

Failure modes the spec implies that a happy-path test would miss. Each gets a test in the task that owns it.

1. **The active entry being evicted.** Auto-add from external sources plus a cap of 8 means eviction runs often; evicting the entry you are looking at would leave the strip with no selection and a page it no longer lists. → Task 1.
2. **Pins outliving their worktrees, and pins for worktrees this window never visited.** The pin set is global and durable, recency is per-window and wiped by a pane restore, so on load they disagree by design. A pinned worktree that no longer exists must not render an entry that navigates nowhere. → Task 1.
3. **The strip's height going stale.** The hide rule flips mid-session and the detail page measures its header to drive the resource list, pinned cards, `ResourceDetailPane`'s insets, the Slack view's scroll insets and `DiffView`'s height. A measurement read once leaves overlapping content. → Task 5.
4. **Following that no longer switches itself off.** Removing the auto-off rule means a window keeps following through navigations that used to end it — so the two-way guard is now the *only* thing stopping a stale cmux focus event from dragging the window back off somewhere the user just went, and the unsaved-edits prompt is the only thing stopping an edit being discarded. Both must still hold with the rule gone, in a plain browser tab as much as in the strip. → Task 6.
5. **A visit recorded for something that is not a worktree page.** The observer sees every location, including `/`, `/worktree/<deleted>` and non-worktree routes; recording those would fill the strip with entries that navigate nowhere. → Task 2.

---

### Task 1: The store

**Files:**
- Create: `ui/src/lib/recents.ts`
- Test: `ui/src/lib/recents.test.ts`

**Interfaces:**
- Produces: `interface RecentEntry { path: string; pinned: boolean; visitedAt: number }`
- Produces: `RECENTS_CAP = 8`, `RECENTS_KEY = "worktree.recents"` (sessionStorage), `RECENT_PINS_KEY = "worktree.recentPins"` (localStorage)
- Produces: `readRecents(): RecentEntry[]`, `visitRecent(path: string): void`, `closeRecent(path: string): void`, `setRecentPinned(path: string, on: boolean): void`, `reorderRecents(paths: readonly string[]): void`, `clearRecents(): void`, `useRecents(): RecentEntry[]`
- Follows `ui/src/lib/sessionFlag.ts`'s shape: a module-level store with `useSyncExternalStore`, so every consumer sees one source of truth.

- [ ] **Step 1: Write the failing tests**

```ts
it("records a visit, newest first", () => {})
it("moves an existing entry to newest rather than duplicating it", () => {})
it("sorts pinned entries ahead of unpinned", () => {})
it("evicts the least-recently-visited unpinned entry past the cap", () => {})
it("never evicts a pinned entry, even past the cap", () => {})
// Review Focus 1
it("never evicts the entry just visited, even when the cap is full of pins", () => {})
it("closes an entry", () => {})
it("clears unpinned entries and keeps pinned ones", () => {})
it("persists pins to localStorage and recency to sessionStorage", () => {})
// Review Focus 2
it("shows a pinned worktree this window has never visited", () => {})
it("keeps a pin whose sessionStorage recency was wiped", () => {})
it("ignores a malformed stored payload rather than throwing", () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/lib/recents.test.ts`
Expected: FAIL — the module does not exist.

- [ ] **Step 3: Implement the store**

Two backing stores, one observable list. Pins are a `string[]` in `localStorage`; recency is `Array<{path, visitedAt}>` in `sessionStorage`. `readRecents` merges them: a pinned path with no local recency still appears (with `visitedAt: 0`). Eviction considers only unpinned entries and never the path just visited.

Review Focus 2's "pin whose worktree no longer exists" is **not** the store's job — it has no worktree list. Task 4 renders only entries matching a known worktree; the store keeps the pin so it returns if the worktree does.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd ui && npx vitest run src/lib/recents.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add ui/src/lib/recents.ts ui/src/lib/recents.test.ts
git commit --signoff -m "feat(ui): a recents store, per-window recency with durable pins"
```

---

### Task 2: The location observer

**Files:**
- Create: `ui/src/hooks/useRecentsRouter.ts`
- Modify: `ui/src/App.tsx` (mount in `FullApp`, inside the `Router`)
- Test: `ui/src/hooks/useRecentsRouter.test.tsx`

**Interfaces:**
- Consumes: Task 1's `visitRecent`; `worktreeAt` from `ui/src/components/CmuxFollower.tsx`.
- Produces: `useRecentsRouter(): void`.

- [ ] **Step 1: Write the failing tests**

```tsx
it("records a visit for the location it mounts at", () => {})
it("records a visit on a pushState navigation", () => {})
it("records a visit on popstate, so WebKit back/forward lands in the strip", () => {})
// Review Focus 5
it("records nothing on the home page", () => {})
it("records nothing on a non-worktree route", () => {})
it("records nothing twice for the same worktree when only the query changes", () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/hooks/useRecentsRouter.test.tsx`
Expected: FAIL — the module does not exist.

- [ ] **Step 3: Implement `useRecentsRouter()`**

Read the location through the Router's hook (which wouter patches `pushState`/`replaceState` to feed, and which hears `popstate`), take `worktreeAt(location)`, and call `visitRecent` only for a non-null path that differs from the last recorded one. Mounting counts, because a steer's `noHook` fallback and every deep link arrive as a fresh document.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd ui && npx vitest run src/hooks/useRecentsRouter.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add ui/src/hooks/useRecentsRouter.ts ui/src/hooks/useRecentsRouter.test.tsx ui/src/App.tsx
git commit --signoff -m "feat(ui): record a recents visit by observing the location"
```

---

### Task 3: The shared workspace label

**Files:**
- Modify: `ui/src/components/CmuxWorkspaceHeader.tsx` (an overflow mode on `CmuxWorkspaceTitles`)
- Modify: `ui/src/pages/WorktreeDetailPage.tsx` (pass the existing wrapping behaviour explicitly)
- Test: `ui/src/components/CmuxWorkspaceHeader.test.tsx`

**Interfaces:**
- Produces: `CmuxWorkspaceTitles` gains `overflow?: "wrap" | "truncate"` (default `"wrap"`, the behaviour today) and `max?: number` (how many matches to render; default all).

- [ ] **Step 1: Write the failing tests**

```tsx
it("wraps by default, as the detail header needs", () => {})
it("truncates when asked, as a strip entry needs", () => {})
it("renders only the first match when max is 1", () => {})
it("renders nothing outside cmux", () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/components/CmuxWorkspaceHeader.test.tsx`
Expected: FAIL — the props do not exist.

- [ ] **Step 3: Add the props**

Default to today's behaviour so the detail header is unchanged in effect. The existing comment explaining *why* it wraps (a workspace title carries status an ellipsis would eat) must survive, extended to say why a strip entry is the exception.

- [ ] **Step 4: Run them and watch them pass, and the detail page's own tests with them**

Run: `cd ui && npx vitest run src/components/CmuxWorkspaceHeader.test.tsx src/pages/WorktreeDetailPage.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/CmuxWorkspaceHeader.tsx ui/src/components/CmuxWorkspaceHeader.test.tsx ui/src/pages/WorktreeDetailPage.tsx
git commit --signoff -m "refactor(ui): let the cmux workspace label truncate for a one-line host"
```

---

### Task 4: The strip

**Files:**
- Create: `ui/src/components/recents/RecentsStrip.tsx`, `ui/src/components/recents/RecentEntry.tsx`
- Test: `ui/src/components/recents/RecentsStrip.test.tsx`

**Interfaces:**
- Consumes: Task 1's store, Task 3's `overflow`/`max`, `useWorktrees()` and `unreadBadge` for counts, `useCmuxMatches(path)` for the workspace label.
- Produces: `RecentsStrip` — renders null when fewer than two worktree entries exist.

- [ ] **Step 1: Write the failing tests**

```tsx
it("renders nothing with no worktree entries", () => {})
it("renders nothing with exactly one worktree entry", () => {})
it("renders Home first and then the entries, pinned ahead of unpinned", () => {})
it("shows each entry's unread count", () => {})
it("shows the cmux workspace label, truncating", () => {})
it("falls back to the worktree name outside cmux", () => {})
it("navigates to a worktree when its entry is clicked", () => {})
it("focuses Home when the Home entry is clicked", () => {})
it("closes an entry", () => {})
it("pins and unpins an entry", () => {})
it("clears recents, which collapses the strip", () => {})
// Review Focus 2
it("skips a pinned entry whose worktree is no longer in the list", () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/components/recents/RecentsStrip.test.tsx`
Expected: FAIL — the components do not exist.

- [ ] **Step 3: Build the strip**

A one-line horizontal row. Each entry: the workspace label (`overflow="truncate"`, `max={1}`), an unread count when non-zero, a close affordance, and a pin affordance. Home carries the back link and the **unread-elsewhere flash** (`Logo exceptPath={activeWorktree}`), which moves here from the detail header. Clicking navigates; the observer in Task 2 records it.

Dragging to reorder: the mechanism is yours (see "left to the builder"), but reordering calls `reorderRecents`.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd ui && npx vitest run src/components/recents/RecentsStrip.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/recents ui/src/components/recents/RecentsStrip.test.tsx
git commit --signoff -m "feat(ui): the recents strip"
```

---

### Task 5: Mount it, and reshape the detail header

**Files:**
- Modify: `ui/src/App.tsx` (render `RecentsStrip`)
- Modify: `ui/src/pages/WorktreeDetailPage.tsx` (the back-home anchor loses its link and its unread flash; the header measurement includes the strip)
- Test: `ui/src/pages/WorktreeDetailPage.test.tsx`

**Interfaces:**
- Consumes: Task 4's `RecentsStrip`.

- [ ] **Step 1: Write the failing tests**

```tsx
it("keeps the back link in the detail header while the strip is hidden", () => {})
it("drops it from the header once the strip is showing", () => {})
it("keeps the Esc key hint in the header either way", () => {})
// Review Focus 3
it("remeasures the sticky offset when the strip appears", () => {})
it("remeasures when the strip disappears", () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/pages/WorktreeDetailPage.test.tsx`
Expected: FAIL — the header is unconditional and the measurement ignores the strip.

- [ ] **Step 3: Mount the strip and make the measurement live**

The strip sits above the detail page's sticky header, below `HomeWorktreeBanner`, which **stays** (`?home=` is about surviving a pane restore, not navigation). The `headerHeight` measurement must observe the strip's height, not read it once: the hide rule flips as you navigate, so the three layouts (home page, one entry, two or more) have three heights, and a stale value leaves the resource list, pinned cards, `ResourceDetailPane`, the Slack view and `DiffView` overlapping.

- [ ] **Step 4: Run them and watch them pass, then the whole suite**

Run: `cd ui && npx vitest run && npx tsc --noEmit`
Expected: PASS, `tsc` clean.

- [ ] **Step 5: Commit**

```bash
git add ui/src/App.tsx ui/src/pages/WorktreeDetailPage.tsx ui/src/pages/WorktreeDetailPage.test.tsx
git commit --signoff -m "feat(ui): mount the recents strip and give it the back-home affordance"
```

---

### Task 6: Following stops switching itself off

**Files:**
- Modify: `ui/src/components/CmuxFollower.tsx` (delete the auto-off branch)
- Modify: `docs/web-ui-architecture.md`
- Test: `ui/src/components/CmuxFollower.test.tsx`

**Interfaces:**
- Consumes: nothing. This task **removes** behaviour; the strip needs no hand-off once the rule is gone.

**Why, in one line:** the rule guessed at intent because following was destructive and invisible; it is now recoverable and visible, so the guess costs more than it buys. The spec's Settled item 1 carries the full argument and the accepted cost.

- [ ] **Step 1: Write the failing tests**

```tsx
it("keeps following when the user opens another worktree themselves", () => {})
it("keeps following when the user goes from a worktree back to the list", () => {})
// Review Focus 4 — the guards that are now load-bearing on their own
it("still asks before discarding unsaved changes, and staying still turns following off", () => {})
it("still ignores a stale focus event for the worktree just left", () => {})
it("still switches cmux on the user's own navigation when two-way sync is on", () => {})
```

The first two are the inversion of existing tests. `CmuxFollower.test.tsx` has `"turns off when the user leaves a worktree page for the list"` and `"turns off when the user opens another worktree themselves"` — **those two must be rewritten, not deleted**: they are the record of the old rule, and their replacements are the record of the new one. Per the house rule, nothing should assert that the old behaviour is gone.

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/components/CmuxFollower.test.tsx`
Expected: FAIL — following is switched off by both navigations.

- [ ] **Step 3: Delete the auto-off branch**

In the location effect, the `if (from !== null) setFollow(false)` arm goes. Everything else in that effect stays exactly as it is — in particular the two-way branch, `expectedRef`, and the guard window, which are now the only protection against a stale focus event dragging the window back.

- [ ] **Step 4: Run them and watch them pass, then the whole suite**

Run: `cd ui && npx vitest run && npx tsc --noEmit`
Expected: PASS, `tsc` clean. Expect other tests in that file to need their expectations updated; read each failure rather than editing it to match.

- [ ] **Step 5: Document the change**

In `docs/web-ui-architecture.md`, replace the description of the auto-off behaviour with what replaced it and why, including that it changes plain browser tabs. The comment block above `CmuxFollower` describes the old rule in prose ("Leaving a worktree page any other way … also turns following off") — that comment is the behaviour's specification and must be rewritten with it.

- [ ] **Step 6: Commit**

```bash
git add ui/src/components/CmuxFollower.tsx ui/src/components/CmuxFollower.test.tsx docs/web-ui-architecture.md
git commit --signoff -m "feat(ui): stop switching follow-cmux off behind the user's back"
```
