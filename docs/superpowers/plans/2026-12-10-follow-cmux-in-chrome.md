# Follow cmux in the window chrome — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put a Follow cmux toggle in each mac window's toolbar, with the page keeping ownership of the state.

**Architecture:** The page stays the owner — its state is in `sessionStorage`, which the app cannot read. It reports `{available, following}` over the existing one-way `worktree` message channel whenever either changes, and exposes a setter on `window` for the toolbar to call, in the same shape as `window.__worktreeNavigate`. The toolbar item is a view onto that.

**Tech Stack:** React/TypeScript + vitest; Swift/AppKit (`NSToolbar`), plain `swiftc`.

**Spec:** `docs/superpowers/specs/2026-12-10-follow-cmux-in-chrome-design.md`

## Global Constraints

- The page owns the state. `useFollowCmux` persists to `sessionStorage` via `sessionFlag`; the app must never try to hold the truth.
- **Browser behaviour must not change.** Every page change is gated on `hasMacBridge()`.
- No Swift tests exist and none are added. The page side gets vitest coverage; the toolbar is verified by hand.
- Two-way sync and the banner's yellow no-worktree state stay in the page.
- Commits `--signoff`; never `git add -A` or `git add .`; `macapp.BundleID` and `macapp.ExecName` unchanged.

## Review Focus

Failure modes the design implies that a happy-path test would miss. Each gets a test in the task that owns it.

1. **The toolbar going stale after a reload or a steer.** The app's copy is a cache; if the page stops reporting after remount the toggle lies about a window-level setting. → Task 1 (report fires on mount, not only on change).
2. **The setter surviving unmount.** Like `__worktreeNavigate`, a stale setter left on `window` would let the toolbar write into a dead React tree. → Task 1.
3. **Browser regression.** The page must render its toggle and the banner's "Stop following" exactly as today with no bridge present. → Task 1.
4. **cmux going away while following.** `available` flips false with `following` still true; the page's banner must stay (it is the only way to turn it off in a browser) while the toolbar item hides. → Task 1 covers the report; Task 2's manual check covers the toolbar.
5. **Two windows disagreeing.** Each window is its own page and its own toolbar, so following one must not move the other. → Task 2's manual check; no page-side test can see two web views.

---

### Task 1: The page reports follow state and accepts a setter

**Files:**
- Modify: `ui/src/lib/macBridge.ts` (a `cmuxFollow` message; `__worktreeSetFollowCmux` on the `Window` global)
- Create: `ui/src/hooks/useMacFollowBridge.ts`
- Modify: `ui/src/App.tsx` (mount it in `FullApp`; it needs the query client for `useCmux`, which comes from the provider above `App`, not from the Router, so placement inside `FullApp` is free)
- Modify: `ui/src/components/FollowCmuxToggle.tsx` (return null under the bridge)
- Modify: `ui/src/components/FollowingCmuxBanner.tsx` (hide "Stop following" under the bridge)
- Test: `ui/src/hooks/useMacFollowBridge.test.tsx`, and additions to `ui/src/components/CmuxFollower.test.tsx`

**Interfaces:**
- Produces: `MacMessage` gains `{ type: "cmuxFollow"; available: boolean; following: boolean }`.
- Produces: `window.__worktreeSetFollowCmux?: (on: boolean) => void`, declared in `macBridge.ts`'s global block, installed while mounted and **deleted** on unmount.
- Produces: `useMacFollowBridge(): void`.
- Consumes: `useFollowCmux()`, `useCmux()`, `hasMacBridge()`, `postToMac`.

- [ ] **Step 1: Write the failing tests**

```tsx
it("reports available and following on mount, not only on change", () => {})
it("reports again when following changes", () => {})
it("reports again when cmux availability changes", () => {})
it("installs a setter that turns following on and off", () => {})
it("deletes the setter on unmount", () => {})
it("does nothing at all without the mac bridge", () => {})
```

And in `CmuxFollower.test.tsx`:

```tsx
it("hides the page's Follow cmux toggle under the mac bridge", () => {})
it("still renders it in a browser", () => {})
it("hides the banner's Stop following under the mac bridge, keeping two-way sync", () => {})
it("keeps the banner's yellow no-worktree state under the mac bridge", () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/hooks/useMacFollowBridge.test.tsx src/components/CmuxFollower.test.tsx`
Expected: FAIL — the module does not exist; the toggle and button render regardless of the bridge.

- [ ] **Step 3: Implement `useMacFollowBridge()`**

Report on mount and whenever `available` or `following` changes. Install the setter while mounted; on unmount delete it only if it is still the one this mount installed (the lesson from `useMacNavigateHook`'s cleanup).

- [ ] **Step 4: Gate the two page controls on `hasMacBridge()`**

`FollowCmuxToggle` returns null. In `FollowingCmuxBanner`, only the "Stop following" button is gated — two-way sync and the yellow state stay in both presentations.

- [ ] **Step 5: Run the tests**

Run: `cd ui && npx vitest run && npx tsc --noEmit`
Expected: PASS, and `tsc` clean.

- [ ] **Step 6: Commit**

```bash
git add ui/src/lib/macBridge.ts ui/src/hooks/useMacFollowBridge.ts ui/src/hooks/useMacFollowBridge.test.tsx ui/src/App.tsx ui/src/components/FollowCmuxToggle.tsx ui/src/components/FollowingCmuxBanner.tsx ui/src/components/CmuxFollower.test.tsx
git commit --signoff -m "feat(ui): report cmux follow state to the mac app and accept it back"
```

---

### Task 2: The toolbar item

No automated tests — see Global Constraints.

**Files:**
- Modify: `internal/macapp/app/FullWindow.swift` (a `followCmux` toolbar item at the trailing edge; state from the bridge)
- Modify: `internal/macapp/app/AppDelegate.swift` (route the `cmuxFollow` message to the sending window)
- Modify: `docs/web-ui-architecture.md`

**Interfaces:**
- Consumes: Task 1's `cmuxFollow` message and `window.__worktreeSetFollowCmux`.

- [ ] **Step 1: Add the item**

Identifier `followCmux`, placed after `.flexibleSpace` so it sits trailing while back/forward/reload/open stay leading. Hidden — not disabled — when the last report said `available: false`; a disabled control invites a hunt for why.

- [ ] **Step 2: Route the message per web view**

`cmuxFollow` arrives from any window's web view, so it must update **that** window, found the way the notification click path finds its originator. It is not a dropdown-only message, and the dropdown never sends it.

- [ ] **Step 3: Call the setter on toggle**

`evaluateJavaScript` into `window.__worktreeSetFollowCmux`, feature-detected rather than assumed present — the page may be on the login or offline screen, where the hook is absent. Nothing to do when it is missing.

- [ ] **Step 4: Build**

Run: `make macapp && swiftc -typecheck internal/macapp/app/*.swift && go test ./internal/macapp/...`
Expected: exit 0, no warnings, tests ok.

- [ ] **Step 5: Document it** in `docs/web-ui-architecture.md`: the message, the setter, why the page owns the state, and that two-way sync stays in the banner.

- [ ] **Step 6: Verify by hand** — the user does this:
  1. Toggle it in the toolbar: the page follows, and the banner appears.
  2. Toggle following from cmux's side; the toolbar reflects it.
  3. Reload the window (⌘R): the toolbar still shows the right state.
  4. Two windows: following one does not move the other.
  5. A server not running inside cmux: the item is absent, not greyed.
  6. In a browser: the page's own toggle and "Stop following" are exactly as before.

- [ ] **Step 7: Commit**

```bash
git add internal/macapp/app/FullWindow.swift internal/macapp/app/AppDelegate.swift docs/web-ui-architecture.md
git commit --signoff -m "feat(macapp): a Follow cmux toggle in the window toolbar"
```
