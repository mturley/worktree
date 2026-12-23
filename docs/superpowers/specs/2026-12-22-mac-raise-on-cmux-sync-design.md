# Raising a mac window when cmux steers it — design

Date: 2026-12-22. Small change.

## Intent

A mac app window with "Synced with cmux" on follows cmux's workspace
switches: switch workspace in the terminal, and the window moves to that
worktree. Today the window moves **where it is** — behind whatever else is on
screen. The point of syncing is to have the worktree's page beside the
terminal you are working in, so a window that has quietly steered itself
underneath three other windows has done half its job.

So: when a cmux switch steers a synced window, bring that window to the front
— **without taking keyboard focus**, because the switch came from the terminal
and the typing belongs there. Mac-only, so the setting for it goes in the
status item's right-click menu rather than the web UI's Settings modal.

## Goals

- A cmux-driven steer leaves the window visible, on top of other windows.
- Focus stays where it was: no `NSApp.activate`, nothing stolen from the
  terminal.
- Opt-out, from the menu bar icon's right-click menu, remembered across
  launches.

## Non-goals

- The browser. A tab cannot raise its own window, and nothing about plain
  browser tabs changes.
- The dropdown panel. It has no cmux sync, and it is already on top when
  shown.
- Space switching. A window on another Space stays there; raising without
  activating cannot move Spaces, and that is the right side to err on.
- Notifications and "Open full UI", which raise *and* activate on purpose.
  Untouched.

## Anti-goals

- Stealing focus from the terminal. That is the failure this design exists to
  avoid; a raise that takes focus is worse than no raise.
- The window rising on the user's **own** navigation. Syncing is two-way — a
  click in the page switches cmux — and a window that jumped forward when you
  clicked inside it would be noise.
- A second source of truth for the follow state. The page owns it
  (`sessionStorage`, per document = per window); the app's copy stays a view.

## Constraints

- The steer happens entirely inside the page: `CmuxFollower` hears
  `cmux_focus` on the SSE stream and calls wouter's `navigate` in the same
  document. The app learns nothing today, so the page has to say so.
- `NSWindow.orderFrontRegardless()` is the raise-without-activating call: it
  moves a window to the front of its level while its app is inactive. The
  existing `FullWindow.raise()` is for steers that *should* activate and goes
  through `WindowManager.raise`, which calls `NSApp.activate`.
- No Swift unit tests exist in this repo (`internal/macapp`'s tests cover
  building, hashing and icons). The Swift side is verified by `make macapp`
  compiling it and by a manual check; the page side is unit-tested.

## Approaches

1. **A one-way bridge message from `CmuxFollower`** (chosen). When a
   navigation caused by a cmux focus event lands, the page posts
   `{ type: "cmuxSteered" }` on the existing `worktree` message channel;
   `AppDelegate` routes it by web view, as `cmuxFollow` already does, and
   raises that window when the setting is on. Small, and it reuses per-window
   routing that is already there and already proven.
2. **Teach the native app to follow cmux itself.** It would need its own
   stream client and its own copy of the follow state the page owns. Two
   sources of truth for something that already works; rejected.
3. **Route cmux steers through the native `steer(toPath:)`.** The app would
   re-navigate a page that has already moved, and that path deliberately
   activates the app for notifications and "Open full UI". Wrong semantics
   and a double navigation; rejected.

## Decisions

- **The message**: `{ type: "cmuxSteered" }`, a new `MacMessage` on the
  one-way `worktree` channel. No payload: the app raises the window the
  message came from, and the path is the page's business.
- **When the page sends it**: only from the cmux-focus path in
  `CmuxFollower` — the listener's own `go(path)`, and the `go(path)` behind
  the "Discard and follow" prompt, which is still a cmux switch answered yes.
  Not from the location effect that pushes cmux the other way, and not when
  the switch is a no-op because the window is already on that worktree.
- **What the app does**: with the setting on, deminiaturize the window if it
  is minimised, then `orderFrontRegardless()`. No `NSApp.activate`, and the
  window is **not** made key — `FullWindow` gets a separate `surface()`
  alongside `raise()` rather than a flag on it, so the activating path cannot
  be changed by accident.
- **The setting**: a checkbox item "Raise window on cmux sync" in the status
  item's right-click menu, between "Close dropdown on Esc" and "Settings",
  backed by `UserDefaults` under `raiseOnCmuxSync` in the same shape as
  `closeOnEsc`. Defaults **on**: it is the behaviour the window ought to have
  had, and it is one click to turn off.
- **Where the setting lives in code**: `AppDelegate`, beside `closeOnEsc`,
  not in `StatusIcon` (which owns only the icon's own defaults).
- **A window that is not syncing** never sends the message, because only a
  syncing page's listener fires. The app does not re-check; the page's report
  is what decides, as it does for the toolbar toggle.
- **Tests**: the page side gets unit tests in `CmuxFollower.test.tsx` — the
  message is posted on a cmux-driven steer, not posted on the page's own
  navigation, not posted when already on the worktree, posted after the
  prompt's "Discard and follow", and absent in a browser (no bridge). The
  Swift side is checked by compiling and by hand.
- **Docs**: `docs/web-ui-architecture.md`'s "Mini view and mac app" section
  gains the message and the menu item.

## Left to the builder

- Exactly where in `CmuxFollower` the post goes (inside `go`, or at each of
  its call sites — `go` is only called from the two cmux-driven paths today,
  which argues for inside it, with a comment saying why that is safe).
- Whether `AppDelegate` reads the default through a stored property with a
  `didSet` (as `closeOnEsc` does) or asks `UserDefaults` each time.

## Out of scope, noted

The other direction has the same flaw and is not ours to fix: a click in the
page switches cmux *and* brings cmux to the front, in a browser tab as well as
in the app. We call `cmux workspace select`, which takes no focus flag —
unlike `cmux open`, `new-workspace` and friends, which all have
`--focus`/`--no-focus`. cmux activates itself on select, so the clean fix is a
`--no-focus` on `select-workspace`, upstream in cmux. Deliberately left out of
this change.
