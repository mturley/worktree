# Raise the mac window on a cmux-driven steer — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When cmux's workspace switch steers a synced mac app window to a
worktree, bring that window to the front without taking keyboard focus, under
a new "Raise window on cmux sync" item in the status item's right-click menu.

**Architecture:** The steer happens inside the page, so the page tells the
app: `CmuxFollower` posts a new one-way `cmuxSteered` message on the existing
`worktree` bridge channel from its cmux-driven navigation path only.
`AppDelegate` routes it to the sending window (as it already does for
`cmuxFollow`) and, when the setting is on, calls a new
`FullWindow.surface()` — deminiaturize plus `orderFrontRegardless()`, with no
`NSApp.activate` and without making the window key.

**Tech Stack:** TypeScript + React + Vitest (`ui/`), Swift/AppKit
(`internal/macapp/app/`), Go (`internal/macapp` build tests).

**Spec:** `docs/superpowers/specs/2026-12-22-mac-raise-on-cmux-sync-design.md`

## Global Constraints

- The page owns the follow state; the app's copy stays a view. No new app-side
  follow state.
- Raising must never call `NSApp.activate`, never `makeKey`, and never switch
  Spaces.
- The existing activating path (`FullWindow.raise()` /
  `WindowManager.raise(_:)`, used by notifications and "Open full UI") is not
  modified.
- Menu item title, verbatim: `Raise window on cmux sync`. `UserDefaults` key,
  verbatim: `raiseOnCmuxSync`. Default: on.
- `internal/macapp` has no Swift unit tests. Swift is verified by `make macapp`
  compiling it and by a manual check; never claim the on-screen behaviour works
  without Mike confirming it.

## Review Focus

Inputs the spec implies that no task's happy path exercises, most likely
first. Each has a test in the task that owns the code, except where the owning
code is Swift and this repo has no Swift tests — those say so and are checked
by hand.

1. **Syncing off** — a cmux focus event arrives at a window that is not
   syncing: nothing navigates, so nothing must be posted. Test in Task 1.
2. **The page's own navigation** — clicking through to another worktree
   switches cmux the other way; the window must not rise under the user's own
   click. Test in Task 1.
3. **Already on that worktree** — cmux reports a switch to the worktree the
   window already shows (e.g. the page's own "Switch cmux" button). No
   navigation happened, so no raise. Test in Task 1.
4. **A prompt answered "Ignore this switch"** — the switch was declined, the
   page stayed put, and a window that rose anyway would be a window rising for
   nothing. Test in Task 1.
5. **A message from a web view that is not a full window** (the dropdown) or
   from a window closed between posting and handling — `windows.window(for:)`
   answers nil and the app must do nothing rather than raise something else.
   Swift: guarded by the same `guard let` as `cmuxFollow`; checked by reading,
   not by a test.

---

### Task 1: The page reports a cmux-driven steer

**Files:**
- Modify: `ui/src/lib/macBridge.ts` (the `MacMessage` union)
- Modify: `ui/src/components/CmuxFollower.tsx` (`go`)
- Modify: `ui/src/components/CmuxFollower.test.tsx`
- Modify: `docs/web-ui-architecture.md` (the bridge message table, ~line 5357)

**Interfaces:**
- Consumes: `postToMac` from `ui/src/lib/macBridge.ts`.
- Produces: the wire message `{ type: "cmuxSteered" }`, which Task 2's Swift
  handler matches on the string `"cmuxSteered"`. No payload.

- [ ] **Step 1: Write the failing tests**

In `CmuxFollower.test.tsx`, add the bridge helper used by
`useMacFollowBridge.test.tsx` (`vi.stubGlobal("webkit", { messageHandlers: {
worktree: { postMessage: post } } })`, returning `post`), remembering
`vi.unstubAllGlobals()` in `afterEach`, and a `describe("the mac bridge")`
block with these tests:

```tsx
it("reports a cmux-driven steer to the app", () => {
  const post = bridge()
  act(() => setFollowCmux(true))
  wrap(<CmuxFollower />)
  focus(B)
  expect(window.location.pathname).toBe(pageOf(B))
  expect(post).toHaveBeenCalledWith({ type: "cmuxSteered" })
})

it("says nothing while following is off", () => {
  const post = bridge()
  wrap(<CmuxFollower />)
  focus(B)
  expect(post).not.toHaveBeenCalled()
})

it("says nothing when the page navigates itself", async () => {
  const post = bridge()
  vi.spyOn(api, "cmux").mockResolvedValue({ available: true, matches: {} })
  act(() => setFollowCmux(true))
  wrap(<CmuxFollower />)
  act(() => navigate(pageOf(B)))
  await waitFor(() => expect(window.location.pathname).toBe(pageOf(B)))
  expect(post).not.toHaveBeenCalled()
})

it("says nothing when cmux reports the worktree already shown", () => {
  const post = bridge()
  act(() => setFollowCmux(true))
  wrap(<CmuxFollower />)
  focus(A)
  expect(post).not.toHaveBeenCalled()
})

it("says nothing when a switch is ignored, and reports one that is followed", async () => {
  const post = bridge()
  act(() => setFollowCmux(true))
  wrap(<><Dirty /><CmuxFollower /></>)
  focus(B)
  await screen.findByText("Unsaved changes")
  expect(post).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole("button", { name: "Discard and follow" }))
  expect(post).toHaveBeenCalledWith({ type: "cmuxSteered" })
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd ui && npx vitest run src/components/CmuxFollower.test.tsx -t "mac bridge"`
Expected: FAIL — the two "reports" tests fail on `post` never being called.
(The three "says nothing" tests pass already; they are the regression fence.)

- [ ] **Step 3: Add `cmuxSteered` to `MacMessage`**

In `ui/src/lib/macBridge.ts`, a new member of the union:
`| { type: "cmuxSteered" }`, with a comment saying the app raises the sending
window without focus when its setting is on, and that only a cmux-driven
navigation sends it.

- [ ] **Step 4: Post it from `go`**

In `CmuxFollower.tsx`, call `postToMac({ type: "cmuxSteered" })` inside `go`,
after `navigateRef.current(...)`. A comment must record why `go` is the right
home: it is called only from the two cmux-driven paths (the focus listener and
the prompt's "Discard and follow"), while the page's own navigation reaches
cmux through the location effect, which does not call `go`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd ui && npx vitest run src/components/CmuxFollower.test.tsx`
Expected: PASS, all tests in the file.

- [ ] **Step 6: Document the message**

In `docs/web-ui-architecture.md`, add a row to the bridge message table
("Mini view and mac app" → **Bridge**), between `view` and `close`:
`cmuxSteered` | `CmuxFollower`'s `go`, i.e. a navigation cmux drove | raises
the sending window without focus, unless "Raise window on cmux sync" is off.
Add it to the per-window list beneath the table alongside `cmuxFollow` (a full
window's message, never the dropdown's).

- [ ] **Step 7: Commit**

```bash
git add ui/src/lib/macBridge.ts ui/src/components/CmuxFollower.tsx \
  ui/src/components/CmuxFollower.test.tsx docs/web-ui-architecture.md
git commit -m "feat(ui): report a cmux-driven steer to the mac app"
```

---

### Task 2: The app raises the window, under a menu toggle

**Files:**
- Modify: `internal/macapp/app/FullWindow.swift` (beside `raise()`, ~line 280)
- Modify: `internal/macapp/app/AppDelegate.swift` (`showMenu`, the
  `userContentController` switch, a new setting property and action)
- Modify: `docs/web-ui-architecture.md` (the "Follow cmux lives in the
  toolbar" bullet, ~line 5493, and the `UserDefaults` keys named around the
  "Close dropdown on Esc" paragraph, ~line 5263)

**Interfaces:**
- Consumes: the `"cmuxSteered"` message from Task 1; `windows.window(for:)`
  (`WindowManager`), already used by the `cmuxFollow` case.
- Produces: `FullWindow.surface()` — raise without focus; and
  `AppDelegate.raiseOnCmuxSync: Bool`, persisted under `raiseOnCmuxSync`.

- [ ] **Step 1: Add `surface()` to `FullWindow`**

```swift
/// Brings the window above other windows **without** activating the app or
/// taking key: the cmux switch came from the terminal, and the typing
/// belongs there. `orderFrontRegardless` is the call that does this while
/// the app is inactive. Deliberately separate from `raise()`, which
/// activates, so a steer that should take focus cannot become one that
/// does not by a flag flip.
///
/// A window on another Space stays there: raising without activating
/// cannot switch Spaces, and yanking the user's Space from under them
/// would be worse than the window waiting where it is.
func surface() {
    if window?.isMiniaturized ?? false { window?.deminiaturize(nil) }
    window?.orderFrontRegardless()
}
```

- [ ] **Step 2: Add the setting to `AppDelegate`**

A stored property in the same shape as `closeOnEsc` (find it and follow it):
read from `UserDefaults.standard.object(forKey: "raiseOnCmuxSync") as? Bool ??
true`, with a `didSet` writing it back. A doc comment stating the default is on
and why: a synced window that steered itself under other windows had done half
its job.

- [ ] **Step 3: Handle the message**

In `userContentController(_:didReceive:)`, a `case "cmuxSteered":` that
guards `raiseOnCmuxSync`, resolves `windows.window(for: message.webView)` with
the same `guard let` the `cmuxFollow` case uses (so the dropdown's web view and
a window closed meanwhile are both no-ops), and calls `surface()` on it.

- [ ] **Step 4: Add the menu item**

In `showMenu()`, after the `closeEsc` item and before `Settings`, an item
titled `Raise window on cmux sync` whose `state` is `.on`/`.off` from the
setting, with a `@objc` toggle action beside `toggleCloseOnEsc` that flips it.

- [ ] **Step 5: Build the app to verify it compiles**

Run: `make macapp`
Expected: it builds into `bin/` with no Swift errors.

- [ ] **Step 6: Run the Go tests**

Run: `go test ./internal/macapp/`
Expected: PASS (the source hash changes; no test pins it to a value).

- [ ] **Step 7: Document the setting**

In `docs/web-ui-architecture.md`: extend the "Follow cmux lives in the
toolbar" bullet with how a cmux-driven steer surfaces the window —
`orderFrontRegardless`, no activation, no key, no Space switch, and why
(the switch came from the terminal). Name the setting and its
`raiseOnCmuxSync` default-on `UserDefaults` key the way "Close dropdown on
Esc" / `closeDropdownOnEsc` is named. Note that cmux's own
coming-to-the-front on a page-driven switch is upstream's: `cmux workspace
select` takes no focus flag.

- [ ] **Step 8: Commit**

```bash
git add internal/macapp/app/FullWindow.swift internal/macapp/app/AppDelegate.swift \
  docs/web-ui-architecture.md
git commit -m "feat(macapp): raise a synced window on a cmux steer, without focus"
```

- [ ] **Step 9: Hand the manual check to Mike**

Report what needs eyes, since no test can see the screen: install
(`NONINTERACTIVE=1 make install`), open a window, turn "Synced with cmux" on,
put another app in front, switch cmux workspaces, and confirm the window comes
forward **and** the keystrokes still go to the terminal. Then the same with the
menu item off, confirming it stays put.
