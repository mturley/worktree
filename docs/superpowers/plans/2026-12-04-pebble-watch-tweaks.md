# Pebble watch app tweaks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the watch app's controls visible and unambiguous (no double clicks, an icon strip, confirmations that name their effect), show task state as the web UI's checkbox, and drop the launcher glance.

**Architecture:** The server gains task `state`/`priority` row fields and an undo preview route that reads what the undo store already keeps (plus the rows and question stored with it). PKJS packs the new fields into row flags and relays the undo preview as a confirmation, reusing the mark-all message keys plus one new title key. The watch drops its multi-click handlers, adds an `ActionBarLayer` to every screen, reuses `markall_window` for undo confirmations, and draws task checkboxes in `row_draw`.

**Tech Stack:** Go (`internal/webui`), PebbleKit JS (CommonJS, Node `node:test`), Pebble C SDK 4.44 (`emery`), host C tests under ASan/UBSan.

**Spec:** `docs/superpowers/specs/2026-12-04-pebble-watch-tweaks-design.md` (builds on `docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md`). Read `docs/reverse-engineering/pebble-platform.md` before any watch task.

## Global Constraints

- No `window_multi_click_subscribe` anywhere in `pebble/src/c` when done.
- Up/Down keep `window_single_repeating_click_subscribe(…, 100, …)`; Select keeps single click + long click (500 ms) opening the hold-Select menu.
- Every bulk change and every undo confirms first with a question naming the effect ("Mark these N unread again?") and the entries.
- Server changes are additive: an old watch app (1.1.0) keeps working against the new server.
- Row flags: bits 0-7 flags (unchanged), bits 8-15 kind (unchanged), bits 16-17 task state, bits 18-19 task priority. State codes: 0 not a task, 1 `not_started`, 2 `in_progress`, 3 `done`. Priority codes: 0 `none`, 1 `low`, 2 `medium`, 3 `high`.
- App version `1.2.0`; UUID unchanged.
- Each JS constant mirrored in `pebble/src/c/proto.h` (the protocol test already fails on drift; extend it).
- Platform findings go in `docs/reverse-engineering/pebble-platform.md` in the same task.
- Commits end with the session's attribution lines.
- Verification commands: Go `go test ./internal/webui/ -run 'Smartwatch|SwUndo|Sw'`; JS `cd pebble && npm run test:js`; C `make -C pebble/test/c`; build `make build-pebble`; all three via `make test-pebble`.

## Review Focus

1. **The 10 s undo offer runs out while its confirmation is open.** The user reads a 12-entry list for 15 s, then presses ✓: the undo must still go through (the server keeps it 30 s). The watch must not drop the pending undo while the undo confirmation is up. → Task 4, `toast_undo_hold`.
2. **A new mark lands while an undo confirmation is open** (the toast's undo is replaced): ✓ must undo what the screen listed, or refuse with a toast; never undo something else silently. → Task 3 (PKJS remembers the undo id the preview was for) and Task 2 (preview of an unknown id is 410).
3. **Undo preview for another session's or an expired undo** answers 410 and never leaks rows. → Task 2 test.
4. **Highlighted task row**: the checkbox stays visible against the highlight colour (drawn white). → Task 6 (`task_box_color` with `highlighted=true`).
5. **Non-task rows and old servers**: a row with no `state` packs state 0 and draws the unread dot exactly as before; a task row from an old server (no `state` field) draws no box and no crash. → Task 3 and Task 6 tests.

---

### Task 1: Task rows carry state and priority

**Files:**
- Modify: `internal/webui/smartwatch_text.go` (`swRow`)
- Modify: `internal/webui/smartwatch_tasks.go` (`swTaskRow`, `swStateWord` if unused afterwards)
- Test: `internal/webui/smartwatch_tasks_test.go`

**Interfaces:**
- Produces: `swRow.State string \`json:"state,omitempty"\`` and `swRow.Priority string \`json:"priority,omitempty"\``, set only on task rows (`Kind: "T"`). Task row `Sub` no longer contains the state word; it keeps priority (when not `none`) and `due <date>`, joined by ` · `.

- [ ] **Step 1: Write the failing test** `TestSmartwatchTaskRowStateAndPriority` (parallel): build `swTaskRow` from a `taskDTO{State: "in_progress", Priority: "high", Due: "2026-12-09T00:00:00Z", …}` with a matcher returning false. Assert `row.State == "in_progress"`, `row.Priority == "high"`, `row.Sub == "high · due 2026-12-09"`. Second case `State: "not_started", Priority: "none", Due: ""` → `Sub == ""`, `Priority == "none"`. Also assert that an activity row (any existing activity row test fixture) marshals without `"state"` in its JSON. Update any existing test expecting the state word in `Sub`.
- [ ] **Step 2: Run** `go test ./internal/webui/ -run SmartwatchTask` — FAIL (no State field).
- [ ] **Step 3: Implement** the two fields and set them in `swTaskRow`; drop the state word from `parts`. Remove `swStateWord` only if nothing else (the task detail body) uses it.
- [ ] **Step 4: Run** `go test ./internal/webui/ -run 'Smartwatch'` — PASS.
- [ ] **Step 5: Commit** "smartwatch: task rows carry state and priority".

### Task 2: Undo preview route

**Files:**
- Modify: `internal/webui/smartwatch_undo.go`
- Modify: `internal/webui/smartwatch_event.go` (`swEventMark`)
- Modify: `internal/webui/smartwatch_markall.go` (preview entry keeps rows; `smartwatchMarkAll` passes them on)
- Modify: `internal/webui/server.go` (route)
- Test: `internal/webui/smartwatch_undo_test.go`, `smartwatch_markall_test.go`, `smartwatch_event_test.go`

**Interfaces:**
- Produces:
  - `swUndo` gains `Action string \`json:"action"\`` — the menu label: `"Mark 12 unread again"`, `"Mark unread again"` for one event marked read, `"Mark read again"` for one marked unread.
  - `func (st *swUndoStore) put(handle string, u swUndoInfo, restore func() error) swUndo` where `type swUndoInfo struct { Summary, Action, Question string; Total int; Rows []swRow }` (Rows: at most 20, the mark-all preview's row cap).
  - `func (st *swUndoStore) peek(handle, id string) (swUndoInfo, error)` — `errSwUndoGone` exactly when `take` would refuse; does not remove.
  - `GET /api/smartwatch/undo/preview?id=<id>` → `200 {api_version, question, total, rows, more}` (`more = total - len(rows)`), `410` "this can no longer be undone" when gone, `400` without `id`.
  - Questions: bulk mark read → `"Mark these N unread again?"`; single event marked read → `"Mark this unread again?"`; single event marked unread → `"Mark this read again?"`.
  - `swPreviewStore.take` returns the rows the preview listed alongside the ops; the mark-all undo stores those rows and `Total = out.Marked`.
  - The single-event undo's row is the event's own (`s.SmartwatchEvent(id)`'s `swRow`); if reading it fails, store the undo with no rows rather than failing the mark.

- [ ] **Step 1: Write failing tests:**
  - `TestSwUndoPreviewAfterMarkAll`: preview + mark-all three events with a watch token; GET the undo preview with `undo.id` → 200, `question == "Mark these 3 unread again?"`, `total == 3`, 3 rows, `more == 0`; the mark-all answer's `undo.action == "Mark 3 unread again"`. Then POST `/undo` with that id still succeeds (peek did not consume).
  - `TestSwUndoPreviewAfterEventMark`: mark one unread event read → preview `question == "Mark this unread again?"`, `action == "Mark unread again"`, 1 row whose `id` is the event's; mark one read event unread → `"Mark this read again?"`, `action == "Mark read again"`.
  - `TestSwUndoPreviewRefusals`: another watch session's token → 410; unknown id → 410; after `/undo` used it → 410; expired (advance the store clock past `swUndoKeep`) → 410; no `id` → 400. A 410 body contains no `"rows"`.
  - Update existing `put` call sites in tests.
- [ ] **Step 2: Run** `go test ./internal/webui/ -run 'SwUndo|SmartwatchUndo|SmartwatchMark'` — FAIL.
- [ ] **Step 3: Implement** `swUndoInfo`, `put`, `peek`, the route (`{"GET /api/smartwatch/undo/preview", s.handleSmartwatchUndoPreview}` beside `POST /api/smartwatch/undo`), and the two callers.
- [ ] **Step 4: Run** `go test ./internal/webui/ -run 'Smartwatch|SwUndo|Sw'` and `go test -race ./internal/webui/ -run 'SwUndo'` — PASS.
- [ ] **Step 5: Docs:** add the route and the `action` field to `docs/web-ui-architecture.md` "Smartwatch API". Commit "smartwatch: undo preview".

### Task 3: PKJS — task flags, undo action, undo preview

**Files:**
- Modify: `pebble/src/pkjs/protocol.js`, `pebble/src/pkjs/app.js`
- Modify: `pebble/package.json` (`messageKeys` += `"UNDO_ACTION"`, `"CONFIRM_TITLE"`)
- Modify: `pebble/src/c/proto.h` (mirrors)
- Test: `pebble/test/js/protocol.test.js`, `pebble/test/js/app.test.js`

**Interfaces:**
- Consumes: Task 1 row fields; Task 2 `undo.action` and `GET /api/smartwatch/undo/preview`.
- Produces:
  - Constants (JS and `proto.h`): `RF_STATE_SHIFT 16`, `RF_PRIO_SHIFT 18`, `REQ_UNDO_PREVIEW 9`.
  - `flagsOf(row)` packs `state` (`not_started`→1, `in_progress`→2, `done`→3, else 0) and `priority` (`low`→1, `medium`→2, `high`→3, else 0).
  - `toastDict(reqId, text, undo)` — third argument becomes the undo object or falsy; adds `UNDO_ACTION: capBytes(undo.action || text, TEXT_MAX)` when undoable. (Existing callers pass `res.undo` / booleans; make every undoable caller pass the undo object.)
  - `confirmDict(reqId, p)` adds `CONFIRM_TITLE` when `p.question` is set.
  - Handler `REQ_UNDO_PREVIEW` (`replay: true`): with no `state.undo` → toast "Nothing to undo"; else GET the preview for `state.undo.id`, remember `state.undoPreview = state.undo.id`, answer `confirmDict` (title = question, total, more; summary/kept/slack 0) + rows as `LIST_CONFIRM` + end — the same shape `markPreview` answers. 410 → toast "Too late to undo" and `state.undo = null`.
  - `REQ_UNDO` with `state.undoPreview` set and `!== state.undo.id` (a newer mark replaced it) → toast "That undo was replaced" and no POST; otherwise as today. `REQ_UNDO` clears `state.undoPreview`. Logout clears it.

- [ ] **Step 1: Write failing tests:**
  - protocol: `flagsOf({kind:'T', state:'in_progress', priority:'high'})` has `(f >> 16) & 3 === 2` and `(f >> 18) & 3 === 3`; `flagsOf({kind:'P', unread:true})` has bits 16-19 zero; `flagsOf({kind:'T'})` (old server) bits 16-19 zero; `toastDict(1, 'Marked 3 read', {id:'u', action:'Mark 3 unread again'}).UNDO_ACTION === 'Mark 3 unread again'`; `confirmDict(1, {question:'Mark these 3 unread again?', total:3}).CONFIRM_TITLE` set; constants match `proto.h` (extend the drift test to the new names).
  - app: mark-all then `REQ_UNDO_PREVIEW` → GET `/api/smartwatch/undo/preview?id=<id>` and dicts `[confirm with CONFIRM_TITLE, 3 rows, end]`; 410 → toast "Too late to undo"; preview, then a new event mark, then `REQ_UNDO` → toast "That undo was replaced" and no POST `/undo`; preview then `REQ_UNDO` → POST `/undo` with the previewed id.
- [ ] **Step 2: Run** `cd pebble && npm run test:js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:js` — PASS; `make build-pebble` — clean.
- [ ] **Step 5: Commit** "pebble: task flags and undo preview on the phone".

### Task 4: Watch — no double clicks, undo through its confirmation

**Files:**
- Modify: `pebble/src/c/home_window.c`, `list_window.c`, `detail_window.c` (click configs)
- Modify: `pebble/src/c/toast.c/.h`, `list_menu.c`, `detail_window.c`/`home_window.c` menus (undo item label and action)
- Modify: `pebble/src/c/markall_window.c/.h`
- Modify: `pebble/README.md` (button map, checklist), `docs/reverse-engineering/pebble-platform.md` (the app no longer uses setup 4; keep the finding itself)

**Interfaces:**
- Consumes: Task 3 `UNDO_ACTION`, `CONFIRM_TITLE`, `REQ_UNDO_PREVIEW`.
- Produces:
  - `void markall_window_push_undo(void);` — opens the confirmation in undo mode: sends `REQ_UNDO_PREVIEW`, header from `CONFIRM_TITLE` (fallback `"Mark %ld read?"` only in mark-all mode), ✓ calls `toast_undo_now()` and pops; Back cancels.
  - `void toast_undo_hold(bool held);` — while held, the pending undo does not expire on the watch (its bar stops emptying); releasing restarts a 10 s offer only if still pending. `markall_window` holds on push in undo mode and releases on unload.
  - `toast_undo_title` now formats `"Undo: <UNDO_ACTION>"` (the stored action text; falls back to the toast text when absent). The `question` parameter goes (no remaining caller).
  - Removed: `toast_double_click_up`, every `double_*_click`, every `window_multi_click_subscribe`.
  - Every menu "Undo: …" item calls `markall_window_push_undo()` (after the menu closes, like mark all) instead of `toast_undo_now()`.
  - Toast undo hint: "Hold ● for Undo" — draw the ● as a filled circle (fonts may lack it); remove the ▲▲ triangles and `s_arrow`.

- [ ] **Step 1:** `grep -n multi_click pebble/src/c` lists 6 subscriptions; remove them and their handlers; route the menus' undo items to `markall_window_push_undo`.
- [ ] **Step 2:** implement `markall_window_push_undo`, `toast_undo_hold`, the stored action text, the new hint.
- [ ] **Step 3: Verify:** `grep -rn "multi_click\|double_click" pebble/src/c` → nothing; `make test-pebble` and `make build-pebble` clean.
- [ ] **Step 4: Emulator check** (if the `pebble` tool's emulator runs headless here; else note it for the on-wrist checklist): mark an event read, hold Select → "Undo: Mark unread again" → confirmation "Mark this unread again?" listing the event → ✓ → toast. Screenshot to the scratchpad.
- [ ] **Step 5:** README button map: Up/Down "tap: move, hold: fast scroll", Select "open / toggle read", hold Select "menu (Undo, Mark all read, filters, …)"; checklist items that used double clicks rewritten through the menu, plus a new item for Review Focus 1 (wait 15 s on the undo confirmation, then ✓). Commit "pebble: no double clicks; undo confirms what it will change".

### Task 5: Watch — icon strip on every screen

**Files:**
- Create: `pebble/resources/images/{up,down,open,menu,mark_read,mark_unread,mark_none}.png` (1-bit PNG, white on transparent, ≤ 18×18 px, drawn to match `check.png`)
- Modify: `pebble/package.json` (resources), `home_window.c`, `list_window.c`, `detail_window.c`, `confirm_dialog.c`, `markall_window.c`
- Create: `pebble/src/c/strip.c/.h`

**Interfaces:**
- Produces (`strip.h`):
  - `typedef enum { STRIP_NONE, STRIP_UP, STRIP_DOWN, STRIP_OPEN, STRIP_MENU, STRIP_MARK_READ, STRIP_MARK_UNREAD, STRIP_MARK_NONE, STRIP_CHECK } StripIcon;`
  - `ActionBarLayer *strip_add(Window *w, ClickConfigProvider cfg, void *ctx, StripIcon up, StripIcon select, StripIcon down);` — creates the action bar, sets its click config provider (the window's own handlers move onto the bar, as `markall_window` does today), black background.
  - `void strip_set(ActionBarLayer *bar, ButtonId b, StripIcon icon);`
  - `void strip_remove(ActionBarLayer *bar);` — destroys it; bitmaps are shared, loaded once, freed in `strip_deinit()` at exit.
  - Content layers' width becomes `bounds.w - ACTION_BAR_WIDTH`.
- Icons per screen (spec table): Home and lists ▲ / `STRIP_OPEN` / ▼; event detail ▲ / mark read|unread|none by `RF_UNREAD`, `RF_CAN_MARK` and kind `S` / ▼, updated whenever the detail's flags change; task/resource detail ▲ / `STRIP_MENU` / ▼; mark-all and undo confirmation ▲ / ✓ / ▼ (✓ hidden while loading, as now); `confirm_dialog` — / ✓ / —.
- `STRIP_OPEN` shows the open arrow with three small dots under it (hold: menu), one bitmap.

- [ ] **Step 1:** draw the PNGs; add resources; implement `strip.c`.
- [ ] **Step 2:** move each window's click config onto its bar (`action_bar_layer_set_click_config_provider`; context via `action_bar_layer_set_context`), narrow content layers, and set icons per screen.
- [ ] **Step 3: Verify:** `make build-pebble` clean, `make test-pebble` green. Emulator screenshots (Home, Activity list, event detail unread and read, confirmation) to the scratchpad; check row titles still fit two lines and the toast is not covered by the strip (narrow the toast to the content width if it is).
- [ ] **Step 4:** platform doc: ActionBarLayer beside a MenuLayer on emery (width, whether the menu's own highlight still draws, repeating clicks through the bar). Commit "pebble: an icon strip shows what each button does".

### Task 6: Watch — task checkboxes

**Files:**
- Create: `pebble/src/c/task_box.c/.h` (pure: no pebble.h)
- Modify: `pebble/src/c/row_draw.c`, `pebble/test/c/test_main.c`, `pebble/test/c/Makefile` (UNITS += task_box.c)

**Interfaces:**
- Consumes: Task 3's flag layout.
- Produces (`task_box.h`):
  - `typedef enum { TB_NONE, TB_NOT_STARTED, TB_IN_PROGRESS, TB_DONE } TaskBoxState;`
  - `TaskBoxState task_box_state(uint32_t flags);` — `(flags >> 16) & 3`.
  - `uint8_t task_box_priority(uint32_t flags);` — `(flags >> 18) & 3`.
  - `uint8_t task_box_color(uint8_t priority, bool highlighted);` — an ARGB8 byte (`GColor.argb`): highlighted → `0xFF` (white); otherwise named constants `TB_COLOR_HIGH 0xF9` (SunsetOrange ≈ Mantine red-4), `TB_COLOR_MEDIUM 0xF8` (ChromeYellow ≈ amber-4), `TB_COLOR_LOW 0xC6` (CobaltBlue ≈ blue-8), `TB_COLOR_NONE 0xC0` (black). The builder may adjust shades after the emulator screenshot; the test uses the constants.
- `row_draw`: when `task_box_state(row->flags) != TB_NONE`, draw a 12×12 rounded box (2 px stroke, radius 3) where the unread dot is, in `(GColor){.argb = task_box_color(...)}`: empty / triangle filling the top-left half (diagonal from top-right to bottom-left, as the web UI's 135° gradient) / filled with a check drawn in lines in the contrasting colour. A task with unread activity keeps the bold title; the dot is not drawn for tasks. `TEXT_X` widens to fit the box only if 12 px does not fit in the current 14.

- [ ] **Step 1: Write failing host tests** `test_task_box`: state/priority decode for each code; a non-task flags value (kind `P`, unread) → `TB_NONE`; `task_box_color(3,false) == TB_COLOR_HIGH`, `task_box_color(0,false) == TB_COLOR_NONE`, any priority highlighted → `0xFF`.
- [ ] **Step 2: Run** `make -C pebble/test/c` — FAIL (no task_box.c).
- [ ] **Step 3: Implement** `task_box.c` and the drawing.
- [ ] **Step 4: Run** `make test-pebble`, `make build-pebble` — PASS/clean. Emulator screenshot of the Tasks list with one task in each state and priority, one highlighted.
- [ ] **Step 5: Commit** "pebble: task checkboxes tinted by priority".

### Task 7: Watch — drop the glance, version, docs

**Files:**
- Delete: `pebble/src/c/glance.c`, `glance.h`
- Modify: `pebble/src/c/home_window.c`, `main.c`, `home_cache.c/.h` (remove `home_cache_glance_text`), `pebble/test/c/test_main.c` (its tests), `pebble/package.json` (`version` `1.2.0`)
- Modify: `pebble/README.md`, `docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md` ("As built": glance removed, double clicks removed, strip added), `docs/reverse-engineering/pebble-platform.md`

**Interfaces:**
- Produces: at launch (`main.c` init), one `app_glance_reload` whose callback adds no slices clears a glance left by 1.1.0. Nothing else touches glances.

- [ ] **Step 1:** remove the glance unit, its calls and its tests; add the launch-time clear.
- [ ] **Step 2: Verify:** `grep -rn glance pebble/src/c` → only the launch clear; `make test-pebble`, `make build-pebble` clean.
- [ ] **Step 3:** docs: README (no glance; button map from Task 4 checked against Task 5's strip), design doc "As built", platform doc (whether `app_glance_reload` with no slices clears the launcher text on emery — to confirm on-wrist; add a checklist item).
- [ ] **Step 4:** push; check the `Pebble app` CI run is green (`gh api "repos/mturley/worktree/actions/runs?head_sha=<sha>"`). Commit "pebble: no glance; 1.2.0".
