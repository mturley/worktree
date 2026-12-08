# Pebble task view options, subtasks, task activity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the watch's Tasks tab the web UI's view options and grouping, show subtasks in a task's detail, add a task activity list, replace the menu glyphs the watch font lacks, and add a small settings bar to filtered/sorted lists.

**Architecture:** The server ports the web UI's task grouping and sorts to Go and answers the Tasks list already grouped, with heading rows (kind `H`). It also answers subtasks in the task detail and a task's merged "Everything" activity through `/api/smartwatch/activity?task_id=`. PKJS relays a new `TASK_VIEW` key and a new list kind. The watch persists the view, draws heading rows it never selects, opens the task activity from the task detail, and draws a one-line settings bar.

**Tech Stack:** Go (`internal/webui`, `internal/tasks`), PebbleKit JS (Node `node:test`), Pebble C SDK 4.44 (`emery`), host C tests.

**Spec:** `docs/superpowers/specs/2026-12-08-pebble-tasks-view-design.md`. Read `docs/reverse-engineering/pebble-platform.md` before any watch task.

## Global Constraints

- No backward compatibility with older watch apps (1.2.0) is required.
- View defaults (server, when a parameter is absent; and the watch's first launch): pin in progress on, pin starred on, show completed off, include archived off, sort `priority`.
- Sorts: `priority|state|due|updated|custom`, the web UI's comparators (`ui/src/lib/taskSections.ts`): master order = rank then id (plain byte comparison); Priority = high, medium, low, none then master; State = in_progress before not_started then master; Due = dated first by date then master; Updated = newest `updated_at` first then master; Completed group = newest `completed_at` first then master.
- Archived gates only done tasks: an open archived task still shows.
- Group headings exactly: "In progress", "Starred", "Other tasks", "Completed"; only non-empty groups; no headings at all when both pins are off and completed is hidden.
- Heading row JSON: `{"kind": "H", "title": "<heading>"}` and no id; it is never selectable, never targeted by an action, mark-all or detail.
- `TASK_VIEW` bits: 0 pin in progress, 1 pin starred, 2 show completed, 3 include archived; bits 8-10 sort index in the order priority(0), state(1), due(2), updated(3), custom(4).
- `LIST_TASK_ACTIVITY` = 6 (5 is `LIST_CONFIRM`).
- Menu labels contain no ✓ (U+2713) or ▸ (U+25B8): toggles read "<name>: On" / "<name>: Off"; submenus end with "…" (U+2026): "Type…", "View…", "Sort…"; the current sort reads "<Sort>: On", the others plain.
- Subtask lines: `[x] text` / `[ ] text`, stored order.
- App version `1.3.0`.
- Read logic lives in `Server` methods the handlers call (CLAUDE.md); new `internal/webui` tests call `t.Parallel()` first unless they set env/globals.
- Constants mirrored between `pebble/src/pkjs/protocol.js` and `pebble/src/c/proto.h` (the drift test covers new names).
- Verification: Go `go test ./internal/webui/`; JS `cd pebble && npm run test:js`; C `make -C pebble/test/c`; build `make build-pebble`; all watch suites `make test-pebble`.

## Review Focus

1. **Selection never lands on a heading**: a Tasks list that starts with a heading selects the first task; Up from the first task under a heading stays put (or goes to the previous task across the heading); Down skips headings; a list of only headings is impossible (headings exist only for non-empty groups). → Task 4 host test on the pure skip function.
2. **Indexes stay right with headings**: Select/detail/open/mark on a task row under a heading resolves that task on the phone (headings occupy indexes like any row). → Task 3 test: detail of row index 1 (after a heading at 0) asks for the task, and a REQ_DETAIL on a heading index answers "gone"-style error.
3. **Task activity paging with filters**: a page shortened by the filters still gives `next` when the unfiltered page was full, so the watch keeps loading. → Task 2 test.
4. **Mark all read on Tasks matches the list**: with Show completed on, the tasks scope includes the completed tasks the list shows; with pins/sorts it is the same set. → Task 1 test.
5. **Long subtask lists**: 40 subtasks with long text stay within the detail body cap, ending "… and N more". → Task 2 test.

---

### Task 1: Server — task view grouping and the Tasks list

**Files:**
- Create: `internal/webui/smartwatch_taskview.go`, `internal/webui/smartwatch_taskview_test.go`
- Modify: `internal/webui/smartwatch_tasks.go` (`swListedTasks`, `SmartwatchTasks`, handler), `internal/webui/smartwatch_markall.go` (`swMarkScope`, tasks scope)

**Interfaces:**
- Produces:
  - `type swTaskView struct { PinInProgress, PinStarred, ShowCompleted, IncludeArchived bool; Sort string }`
  - `func swDefaultTaskView() swTaskView`
  - `func swParseTaskView(v url.Values) (swTaskView, error)` — `1`/`true` on, `0`/`false` off, absent default; unknown sort → error (handler answers 400 "unknown sort").
  - `type swTaskGroup struct { Heading string; Tasks []tasks.Task }`
  - `func swTaskGroups(ts []tasks.Task, v swTaskView) []swTaskGroup` — pure; non-empty groups only; Heading "" for the single unheaded group (no pins, completed hidden).
  - `func (s *Server) swListedTasks(v swTaskView) ([]tasks.Task, error)` — `tasks.List` with `IncludeCompleted: v.ShowCompleted, IncludeArchived: v.IncludeArchived`.
  - `func (s *Server) SmartwatchTasks(v swTaskView) (swList, error)` — heading rows then task rows per group.
  - `swMarkScope` gains `View *swTaskView \`json:"view,omitempty"\``; the `tasks` scope uses it (nil = default) for the listed set.

- [ ] **Step 1: Failing tests** (parallel, pure, `smartwatch_taskview_test.go`): build tasks with `tasks.Task{ID, State, Priority, Starred, Due, Rank, UpdatedAt, CompletedAt, Archived}`:
  - `TestSwTaskGroupsDefault`: in-progress starred task lands only in "In progress"; starred not-started only in "Starred"; rest in "Other tasks"; within each, priority order then rank; headings in that order; an empty group is absent.
  - `TestSwTaskGroupsNoPins`: both pins off, completed hidden → one group with Heading "".
  - `TestSwTaskGroupsSorts`: one case per sort over the same tasks asserting ID order (state, due with undated last, updated newest first, custom by rank then id with equal ranks).
  - `TestSwTaskGroupsCompleted`: ShowCompleted → last group "Completed", newest completed first; archived done task present only with IncludeArchived; an archived open task present either way.
  - `TestSwParseTaskView`: absent → defaults; `sort=bogus` → error; `pin_starred=0` → off.
  - Handler test `TestSmartwatchTasksHeadings`: GET `/api/smartwatch/tasks` with a watch token → rows `[{kind:"H",title:"In progress"}, task…, {kind:"H",title:"Other tasks"}, task…]`; `?sort=bogus` → 400.
  - `TestSmartwatchMarkAllTasksScopeView` (Review Focus 4): with an unread event on a completed task, preview with `{"kind":"tasks","view":{...show_completed true}}` lists it; default view does not.
- [ ] **Step 2: Run** `go test ./internal/webui/ -run 'SwTask|SmartwatchTasks|SmartwatchMarkAll'` — FAIL.
- [ ] **Step 3: Implement.** JSON tags on `swTaskView`: `pin_in_progress`, `pin_starred`, `show_completed`, `include_archived`, `sort`.
- [ ] **Step 4: Run** `go test ./internal/webui/` — PASS.
- [ ] **Step 5:** docs/web-ui-architecture.md "Smartwatch API": the new params, heading rows, `view` on the tasks scope. Commit "smartwatch: task view options and grouped Tasks list".

### Task 2: Server — subtasks and task activity

**Files:**
- Modify: `internal/webui/smartwatch_tasks.go` (detail), `internal/webui/tasks_detail_api.go` (extract the merged feed), `internal/webui/smartwatch_activity.go`, `internal/webui/smartwatch_markall.go` (scope `task_activity`)
- Test: `smartwatch_tasks_test.go`, `smartwatch_activity_test.go`, `smartwatch_markall_test.go`, existing task activity tests must stay green

**Interfaces:**
- Produces:
  - `swTaskDetail.Subtasks []swSubtask \`json:"subtasks"\`` with `type swSubtask struct { Text string \`json:"text"\`; Checked bool \`json:"checked"\` }`, each text cut to `swTitleMax`; the list is cut so the subtasks' total text stays within `swBodyMax`, with `SubtasksMore int \`json:"subtasks_more"\`` counting the cut ones.
  - `func (s *Server) TaskActivity(id int64, filter, resType, resID, before string, limit int) ([]TimelineEvent, error)` — the body of `handleTaskActivity`'s merge (all four filters), now called by it; errors keep their mapping (not found → 404, bad filter → 400) via typed errors.
  - `swActivityQuery.TaskID int64`; `GET /api/smartwatch/activity?task_id=<id>` (with `resource_type/resource_id` → 400) lists `TaskActivity(id, "all", …)` filtered in Go: `UnreadOnly` (`ev.Unread`), `HumansOnly` (`humanEvent`), `Types` (the event's type in the chosen filter keys' types). `next` = the last unfiltered event's TS when the unfiltered page was full.
  - Scope `{"kind":"task_activity","task_id":N, humans_only, types}`: in scope = the task's "all" feed, unread, filtered the same way.

- [ ] **Step 1: Failing tests:**
  - `TestSmartwatchTaskSubtasks`: task with subtasks `a` (checked), `b` → `subtasks == [{a,true},{b,false}]`, `subtasks_more == 0`; 40 subtasks of 80 chars → total text ≤ `swBodyMax`, `subtasks_more == 40 - len(subtasks)` (Review Focus 5).
  - `TestSmartwatchTaskActivity`: a task linking a PR, events on both → `?task_id=` rows include both, newest first; `unread_only=1` leaves out a read one; `task_id` with `resource_type` → 400; unknown task → 404.
  - `TestSmartwatchTaskActivityShortPage` (Review Focus 3): `limit=2`, three events where the newest two are read, `unread_only=1` → 0 rows and a non-empty `next`; following `before=next` returns the unread one.
  - `TestSmartwatchMarkAllTaskActivity`: preview of the `task_activity` scope counts the PR's unread event and the task's own; mark-all marks both.
- [ ] **Step 2: Run** `go test ./internal/webui/ -run 'SmartwatchTask|TaskActivity|SmartwatchMarkAll'` — FAIL.
- [ ] **Step 3: Implement**; `handleTaskActivity` keeps its exact responses (its tests prove it).
- [ ] **Step 4: Run** `go test ./internal/webui/` — PASS.
- [ ] **Step 5:** architecture doc; commit "smartwatch: subtasks and a task's activity".

### Task 3: PKJS — view, headings, task activity, subtasks

**Files:**
- Modify: `pebble/src/pkjs/app.js`, `pebble/src/pkjs/protocol.js`, `pebble/package.json` (messageKeys += `TASK_VIEW`), `pebble/src/c/proto.h`
- Test: `pebble/test/js/app.test.js`, `pebble/test/js/protocol.test.js`

**Interfaces:**
- Consumes: Task 1's params and heading rows; Task 2's `subtasks`, `subtasks_more`, `?task_id=`, scope `task_activity`.
- Produces:
  - Constants: `LIST_TASK_ACTIVITY 6`, `TV_PIN_IN_PROGRESS 1`, `TV_PIN_STARRED 2`, `TV_SHOW_COMPLETED 4`, `TV_INCLUDE_ARCHIVED 8`, `TV_SORT_SHIFT 8`, and `TASK_SORTS = ['priority','state','due','updated','custom']` (JS only).
  - `protocol.taskViewQuery(bits)` → `{pin_in_progress:'1'|'0', pin_starred, show_completed, include_archived, sort}`; a sort index past the list → `priority`.
  - `protocol.flagsOf` gives kind `H` rows the kind letter `H` and no other flags.
  - Tasks list requests send `taskViewQuery(payload.TASK_VIEW || 0)`; the remembered entry keeps the view for the tasks mark-all scope (`{kind:'tasks', view:{...}}`).
  - `LIST_TASK_ACTIVITY`: path `/api/smartwatch/activity`, filtered like resource activity, `INDEX` = the Tasks row whose activity it lists (`entry.task` = that row; its `id` → `task_id`). Mark-all scope from it (INDEX < 0) = `{kind:'task_activity', task_id, ...filters}`; rows under it open details/actions like other activity rows.
  - REQ_DETAIL / REQ_ACTION / REQ_PREVIEW on a heading row → the "gone" error, never a request.
  - `taskBody`: description, counts line, then one subtask per line (`[x] `/`[ ] `), "… and N more" when `subtasks_more > 0`, then links.
- [ ] **Step 1: Failing tests:** `taskViewQuery(TV_PIN_STARRED | (2 << 8))` → pins `0`/`1`, `sort:'due'`; Tasks list request with `TASK_VIEW` hits `/api/smartwatch/tasks?pin_in_progress=…&sort=…`; a heading row's dict has kind `H` (`(flags >> 8) & 0xff === 72`); REQ_DETAIL on index 0 (heading) → error and no GET; REQ_DETAIL on index 1 → GET `/api/smartwatch/task?id=…` (Review Focus 2); `LIST_TASK_ACTIVITY` with INDEX 1 → GET `/api/smartwatch/activity` with `task_id`; its mark-all scope is `task_activity`; tasks mark-all scope carries the list's view; task detail body has `[x] a` / `[ ] b` lines and "… and 3 more"; constants drift test includes the new names.
- [ ] **Step 2: Run** `cd pebble && npm run test:js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:js` — PASS; `make build-pebble` clean.
- [ ] **Step 5: Commit** "pebble: task view, headings and task activity on the phone".

### Task 4: Watch — menu labels, view options, heading rows

**Files:**
- Create: `pebble/src/c/task_view.c/.h` (pure), `pebble/src/c/task_view_store.c/.h` (persist), `pebble/src/c/rowskip.c/.h` (pure)
- Modify: `pebble/src/c/list_menu.c/.h`, `list_window.c`, `row_draw.c/.h`, `comm.c/.h` (send `TASK_VIEW`), `home_cache.h` (new persist key `PERSIST_KEY_TASK_VIEW 3`), `pebble/test/c/test_main.c`, `pebble/test/c/Makefile`, `docs/reverse-engineering/pebble-platform.md`

**Interfaces:**
- Consumes: Task 3's constants and `H` rows.
- Produces:
  - `typedef struct { uint8_t bits; uint8_t sort; } TaskView;` `TaskView task_view_default(void);` `uint32_t task_view_pack(TaskView v);` (bits | sort << 8) `const char *task_view_sort_label(uint8_t sort);` ("Priority", "State", "Due date", "Updated", "Custom").
  - `TaskView task_view_store_get(void); void task_view_store_set(TaskView v);`
  - `bool comm_request_list(const CommReceiver *from, uint8_t list_kind, Filters f, TaskView view, uint16_t page, uint16_t index);` — `TASK_VIEW` sent for `LIST_TASKS`.
  - `int rowskip_next(const char *kinds, uint16_t count, int from, int dir);` — `kinds[i]` is row i's kind letter; returns the nearest index from `from` in `dir` (+1/-1) whose kind is not `H`, or `from` when none; `int rowskip_first(const char *kinds, uint16_t count);` — first non-`H` or 0. (`list_window` builds the kinds from the rowstore's flags.)
  - `row_draw` draws an `H` row as a header (height `ROW_HEADER_H 18`, Gothic 14 bold, grey band); `list_window`'s `cell_height` uses it; Select on an `H` row does nothing; actions never target one.
  - `list_menu_open` gains `bool with_task_view` → "View…" (Pin in progress / Pin starred / Show completed, and Include archived only while Show completed is on, each "<name>: On|Off") and "Sort…" (five choices, current "<Sort>: On"); a change calls a new `on_task_view` callback, and the Tasks list reloads from the top.
  - Every label written per the Global Constraints (no ✓/▸).
- [ ] **Step 1: Failing host tests** `test_task_view` (default = pins on, sort 0; pack of a custom view; sort label of 5 → "Priority" fallback) and `test_rowskip` (Review Focus 1: kinds `"HTTHT"`: first → 1; next from 2 down → 4; next from 1 up → 1 (none above); next from 4 up → 2; `"TTT"` unchanged behaviour).
- [ ] **Step 2: Run** `make -C pebble/test/c` — FAIL.
- [ ] **Step 3: Implement**; filter labels in `list_menu.c` change to the On/Off form; `filters_store`'s persisted struct is unchanged.
- [ ] **Step 4: Run** `make test-pebble`, `make build-pebble` — PASS/clean.
- [ ] **Step 5:** platform doc: ✓ and ▸ render as rectangles in ActionMenu labels on emery (user-observed); "…" renders. Commit "pebble: task view options, headings, glyph-free menu labels".

### Task 5: Watch — task activity from the task detail

**Files:**
- Modify: `pebble/src/c/detail_window.c`, `list_window.c/.h`, `proto.h` (if not done), `pebble/README.md`

**Interfaces:**
- Consumes: Task 3's `LIST_TASK_ACTIVITY`; Task 4's `comm_request_list`.
- Produces: in a task's detail (opened from the Tasks list), Select pushes `list_window_push(LIST_TASK_ACTIVITY, <task row index>, <task title>, <task row flags>)`; the strip's Select icon is `STRIP_OPEN` there. `list_window` handles `LIST_TASK_ACTIVITY` like `LIST_RESOURCE_ACTIVITY`: header = the task's title, activity filters apply, rows open event details, mark all read targets the list (`index -1`), "Open on desktop"/"Switch cmux" act on rows only (no task-level open). `s_lists` grows to `LIST_TASK_ACTIVITY + 1`.
- [ ] **Step 1:** implement; host tests unaffected.
- [ ] **Step 2: Verify** `make test-pebble`, `make build-pebble` clean.
- [ ] **Step 3:** README button map (task detail Select = activity) and checklist items: open a task's activity, filters apply, mark all read from it, back returns to the detail then the Tasks list. Commit "pebble: a task's activity from its detail".

### Task 6: Watch — settings bar, version, docs

**Files:**
- Modify: `pebble/src/c/filters.c/.h`, `task_view.c/.h`, `list_window.c`, `toast.c` (only if the bar must sit under the toast), `pebble/package.json` (`1.3.0`), `pebble/test/c/test_main.c`, `pebble/README.md`, `docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md` ("As built"), `docs/reverse-engineering/pebble-platform.md` if anything new

**Interfaces:**
- Produces:
  - `void filters_summary(Filters f, const char *const *type_labels, uint8_t n_types, char *out, size_t n);` — "Unread · Humans · CI" (one or two types named, more as "3 types"), "All activity" when nothing is on.
  - `void task_view_summary(TaskView v, char *out, size_t n);` — "<Sort>" then " · Pinned: in progress, starred" (only the pins on; "Pinned: …" omitted when none) then " · +completed" / " · +completed, archived".
  - The list header names only the list ("Activity", "Tasks", "Resources") or the resource/task; `filters_header` is removed or reduced to that.
  - A bar layer: ~18 px tall at the bottom of the content area (left of the strip), Gothic 14, on Activity, resource activity, task activity and Tasks lists; none on Resources. The MenuLayer shrinks by its height there. The toast, when shown, draws over it.
- [ ] **Step 1: Failing host tests** `test_filters_summary` (defaults → "Unread"; none → "All activity"; unread+humans+2 types → "Unread · Humans · CI · Review"; 3 types → "… · 3 types"; cuts to `n`) and `test_task_view_summary` (default → "Priority · Pinned: in progress, starred"; no pins, completed+archived, sort due → "Due date · +completed, archived").
- [ ] **Step 2: Run** `make -C pebble/test/c` — FAIL.
- [ ] **Step 3: Implement**; version 1.3.0.
- [ ] **Step 4: Run** `make test-pebble`, `make build-pebble`.
- [ ] **Step 5:** README (bar, version, checklist item for the bar and headings), design doc "As built: 2026-12-08". Push; check the "Pebble app" CI run is green. Commit "pebble: settings bar; 1.3.0".
