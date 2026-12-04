# Pebble watch app: clearer controls, task checkboxes, no glance

A short design for a round of changes to the watch app (`pebble/`) after the
first on-wrist use of v1.1.0. Builds on
`2026-12-01-pebble-watch-app-design.md`.

## Why

- **An accident nobody could see coming.** Quick taps on Up while scrolling
  read as a double click, which is "undo". The confirmation said only
  "Undo: Marked 12 read?", and Select marked 12 events unread again. The user
  had forgotten what the controls did and nothing on screen told them.
- **Controls are undiscoverable.** Nothing shows what each button does.
- **Scrolling lags** by up to seconds. A likely cause is the double-click
  handlers on Up/Down: the watch cannot act on a press until it has ruled out
  a double click.
- **Task state is a word** ("in progress") where the web UI shows a checkbox.
- **The launcher glance shows stale counts**: it only updates while the app
  runs. The user wants no counts there at all.

## Goals

1. No double clicks anywhere. Up/Down only scroll (tap to move, hold to
   repeat). Everything the double clicks did stays in the hold-Select menu.
2. Every confirmation says what will happen and to what.
3. A permanent icon strip shows what each button does on every list, detail
   and confirmation screen.
4. Task rows show the web UI's checkbox for state, tinted by priority.
5. No app glance.

## Non-goals

- Further lag work beyond removing double clicks. The user will judge what
  remains on the watch, and that may become a later round.
- A button-hint overlay or a separate guide screen (option B/C of the
  brainstorm). The user chose the permanent strip to try first.

## Anti-goals

- Any state change in bulk without a confirmation naming its effect and its
  entries.
- A confirmation whose wording describes the past action ("Marked 12 read")
  instead of what pressing Select now does.

## Approaches considered (button hints)

- **A. Permanent icon strip (chosen by the user, to try).** The standard
  Pebble `ActionBarLayer` down the right edge, one icon per button. Always
  visible; costs about 30 of the screen's 200 px of row width.
- B. A "Buttons" guide screen opened from the hold-Select menu. No space
  cost, but only found by someone who already knows the menu.
- C. Hints that show for ~1.5 s each time a screen opens, plus a menu item to
  bring them back. Discoverable without the space cost; recommended in the
  brainstorm, but the user wants to feel the strip first.

## Design

### 1. Clicks

- Lists, detail windows: remove both `window_multi_click_subscribe` calls and
  `toast_double_click_up`. Up/Down keep
  `window_single_repeating_click_subscribe`. Select keeps its single and long
  clicks.
- The hold-Select menus already hold "Undo: …" and "Mark all read…"; nothing
  else moves. README's button map and checklist, and the platform doc's note
  that the app uses setup 4, are updated.

### 2. Confirmations

- **Undo of a bulk mark** ("Undo: …" in the menu) opens a confirmation in the
  mark-all style: header "Mark these N unread again?" (or "read again", for
  the undo of a mark-unread), the entries listed, ✓ on Select. The server
  answers a preview of what the pending undo would change:
  `GET /api/smartwatch/undo/preview?token=<undo token>` → count, the
  question, up to 20 rows (same row shape and caps as the mark-all preview).
  The watch reuses `markall_window` for it rather than a second list screen.
- **Undo of a single mark** uses the same confirmation with one entry:
  "Mark this unread again?" (or read) above the event's row. (Plan-time
  simplification of "confirm_dialog with the title in the question": one
  screen for every undo, and a long title is not cut to fit a sentence.)
- The menu's undo item text says the effect too: "Undo: mark 12 unread
  again", not the past-tense toast text.
- **Single toggle in an event detail** (Select) stays one press with no
  confirmation (builder's call, user may override): it affects one item, the
  toast names it, and it can be undone. The strip's Select icon shows which
  way it will go before the press.
- Every confirmation window shows ✓ on Select in its strip.

### 3. The icon strip

`ActionBarLayer` on list windows, detail windows, the mark-all/undo
confirmation and `confirm_dialog`. Content layers shrink to the left of it
(`ACTION_BAR_WIDTH`). Icons are PNG resources, 1-bit style, drawn for
`emery`:

| Screen | Up | Select | Down |
|---|---|---|---|
| Lists | ▲ | open › with a small "hold: menu" dots mark | ▼ |
| Event detail | ▲ | "mark read" or "mark unread" icon, greyed when the event cannot be marked (Slack, no mark) | ▼ |
| Task / resource detail | ▲ | menu dots (Select has no tap action) | ▼ |
| Confirmations with a list (mark all, bulk undo) | ▲ | ✓ | ▼ |
| `confirm_dialog` | — | ✓ | — |

Back cancels every confirmation, as it does now; the strip has no Back slot,
so the confirmation's header text ends in "?" and Back is the only way out
other than ✓.

The Select icon on a detail updates when its read state changes. Strip colour
follows the screen (list background white, strip black; detail likewise).

### 4. Task checkboxes

- **Server:** task rows gain `state` (`not_started` / `in_progress` /
  `done`) and `priority` (`high` / `medium` / `low` / `none`); the subtitle
  drops the state word and keeps priority and due date
  (`swTaskRow`, `internal/webui/smartwatch_tasks.go`). The task detail's
  body may keep its state line.
- **PKJS:** packs both into the row's flags (two bits each above the
  existing ones; `RF_KIND_SHIFT` stays where it is).
- **Watch:** `row_draw` draws, for task rows, a rounded box in place of the
  unread dot: empty, diagonally half-filled, or filled with a check. The
  unread state of a task (it has unread activity) moves to bold title only.
- **Colours,** nearest Pebble palette to the web UI's priority ink: high red
  (`GColorRed`/`GColorSunsetOrange`), medium amber (`GColorChromeYellow`),
  low blue (`GColorBlueMoon`/`GColorCobaltBlue`), none black. On the
  highlighted row the box is drawn white. Exact shades are the builder's
  call; check contrast on the emulator screenshot.

### 5. No glance

Remove `glance.c/.h` and their calls in `home_window.c`; a final
`app_glance_reload` with no slices runs once at launch so an installed
glance from v1.1.0 is cleared. `home_cache_glance_text` and its tests go.
Bump the app version to 1.2.0.

## Constraints

- Server, PKJS and watch ship together; the server change is additive (new
  fields, new route), so an old watch app still works against a new server.
- Tests: Go tests for the new fields and the undo preview route; Node tests
  for the flag packing and the preview request; host C tests for the flag
  unpacking and the checkbox's state mapping. `make test-pebble` and CI stay
  green.
- Record any platform behaviour learned (ActionBarLayer with MenuLayer on
  emery, glance clearing) in `docs/reverse-engineering/pebble-platform.md`.

## Left to the builder

Icon artwork, exact colours, the undo preview's internals (it reads the
existing undo store), and whether `confirm_dialog` and `markall_window`
share code for the strip.
