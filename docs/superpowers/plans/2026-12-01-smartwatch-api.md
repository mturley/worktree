# Smartwatch API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the server side of the Pebble watch app: every `/api/smartwatch/*` route the v1
watch app needs (home counts, activity, event/task/resource lists and details, mark read/unread,
mark all read with preview, undo, open on desktop, switch cmux), behind watch-only sessions.

**Architecture:** Each route is a thin handler over a `Server` method in `internal/webui`
(`smartwatch_*.go`), reusing the web UI's read paths (`Timeline`, `EventByID`, `AllResources`,
`tasks.List`, `taskDetail`, `AppUnread`) and write paths (`MarkEventRead`/`MarkEventUnread`,
`unread.Mark`). The server shapes everything for a 200×228 screen: plain, rune-truncated text,
Unix-second times, a one-letter kind. Watch sessions are a scope on `ui_sessions`; undo and
mark-all previews live in per-`Server`, per-session in-memory stores.

**Tech Stack:** Go (net/http, database/sql on SQLite), existing `internal/uisession`,
`internal/unread`, `internal/tasks`, `internal/cmux`; one small React/TypeScript change (Devices
tab) with vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md`. Read with it:
`docs/reverse-engineering/pebble-platform.md`, `docs/web-ui-architecture.md` ("Smartwatch API",
"Unread", "Authentication and remote access"), and `.claude/CLAUDE.md` ("Writing Go tests").

The watch app itself (C + PebbleKit JS in `pebble/`) is a separate plan, written once this API
exists.

## Global Constraints

- Every route is under `/api/smartwatch/`, takes its session from `Authorization: Bearer` only
  (never the cookie), and every JSON answer carries `"api_version": 1` (`smartwatchAPIVersion`).
- Watch sessions have scope `smartwatch`; browser sessions scope `""`. A session is refused (401
  with `X-Worktree-Login-Required: 1`) on any path of the other scope.
- Strings are cut on the server, by runes, with `…` counted inside the limit: titles **60**,
  subtitles (`sub`) **40**, bodies **600**. Markdown and Slack mrkdwn are stripped to plain text.
- Times are **Unix seconds** (`int64`); 0 when unknown.
- Lists page **20** rows by default, **50** at most; `next` is an opaque cursor (the last row's
  `ts` string), empty at the end.
- **No route contacts Slack, GitHub or Jira.** Slack rows are listed but never marked: their
  `can_mark` is false and mark all read leaves them out.
- Undo data is kept **30 s** per session; mark-all previews **120 s**. Both in memory, per
  `Server` field (never a package global: tests build many `Server`s concurrently).
- The watch sends only an item's kind and id; the server resolves worktree paths, links and
  workspaces itself.
- **Open on desktop** opens the system default browser only (`open` on macOS, `xdg-open` on
  Linux), never `cmux open`.
- **Switch cmux** is offered only when `s.cmuxEnabled()` and a workspace matches.
- New `internal/webui` tests call `t.Parallel()` first, except those using `securedServer` (it
  assigns `loginFailDelay`), which stay serial. Run `go test -race ./internal/webui/` at the end.
- Each task adds its routes to the "HTTP API surface" table in `docs/web-ui-architecture.md` and
  keeps its "Smartwatch API" section true.

## Review Focus

- **A watch token revoked or expired mid-session** must answer 401 with the login header on every
  smartwatch route, so the watch can say "Logged out". Pinned in Task 1.
- **An event arriving between a mark-all preview and its confirm** must stay unread, even when it
  belongs to a resource whose cursor the confirm moves. Pinned in Task 10.
- **An undo after something else moved the same cursor** (a browser marked more read) must answer
  409, never rewind past the newer write. Pinned in Task 3.
- **Titles with emoji, CJK, markdown links or newlines** must come out as one plain line, cut
  without splitting a rune. Pinned in Task 2.
- **cmux off or no matching workspace**: rows carry no `cmux_switchable` flag and `/cmux-switch` answers
  409/404 without running cmux. Pinned in Task 11.

---

### Task 1: Watch-only sessions (session scope)

**Files:**
- Modify: `internal/db/migrate.go` (bump `schemaVersion` to 6; `addColumnIfMissing(conn, "ui_sessions", "scope", "TEXT NOT NULL DEFAULT ''")`)
- Modify: `internal/db/db_test.go` (`schemaFingerprint`)
- Modify: `internal/uisession/uisession.go`
- Modify: `internal/webui/auth.go`, `internal/webui/smartwatch_api.go`
- Modify: `ui/src/api/types.ts`, `ui/src/components/DevicesPanel.tsx`
- Test: `internal/uisession/uisession_test.go`, `internal/webui/smartwatch_api_test.go`, `internal/webui/auth_test.go`, `ui/src/components/DevicesPanel.test.tsx`

**Interfaces:**
- Produces: `uisession.ScopeBrowser = ""`, `uisession.ScopeSmartwatch = "smartwatch"`;
  `Session.Scope string`; `(*Store).CreateScoped(label, scope string) (string, Session, error)`
  (`Create(label)` stays, = `CreateScoped(label, ScopeBrowser)`); `Lookup` and `List` fill
  `Scope`. `sessionDTO.Scope string \`json:"scope,omitempty"\``.

- [ ] **Step 1: Write the failing tests**

`uisession_test.go`: `TestCreateScopedRoundTrips` — `CreateScoped("w", ScopeSmartwatch)`, then
`Lookup(token)` and `List()` both report `Scope == "smartwatch"`; `Create("b")` reports `""`.

`smartwatch_api_test.go` (serial, uses `securedServer`):
- `TestSmartwatchTokenRefusedAsCookie`: the watch token sent as `worktree_session` cookie to
  `GET /api/session` → 401 with `X-Worktree-Login-Required: 1`.
- `TestBrowserSessionRefusedAsBearer`: a browser token (from `login`) sent as `Authorization:
  Bearer` to `GET /api/smartwatch/ping` → 401.
- `TestExpiredSmartwatchTokenIsRefused`: advance the `testClock` past `uisession.Lifetime`;
  `GET /api/smartwatch/ping` → 401 with the login header.
- `TestSmartwatchSessionListedWithScope`: after a watch login, `GET /api/sessions` (browser
  cookie) lists an entry with `"scope":"smartwatch"`.

`DevicesPanel.test.tsx`: a session with `scope: "smartwatch"` renders a watch icon
(`aria-label="Watch"`) instead of the browser icon.

- [ ] **Step 2: Run to verify they fail**

Run: `go test ./internal/uisession/ ./internal/webui/ -run 'Scoped|RefusedAs|ExpiredSmartwatch|ListedWithScope'` and `cd ui && npx vitest run DevicesPanel`
Expected: FAIL (`CreateScoped` undefined; scope missing).

- [ ] **Step 3: Implement**

Migration + `Session.Scope` + `CreateScoped`. In `requireSession`, after `sessionFromRequest`,
refuse when `isSmartwatchPath(path) != (sess.Scope == uisession.ScopeSmartwatch)` (same 401 and
header as "no session"). `handleSmartwatchLogin` uses `CreateScoped(label, ScopeSmartwatch)`.
`tosessionDTO` copies `Scope`; `types.ts` adds `scope?: string`; `DevicesPanel` picks the icon.
Update the `schemaFingerprint` to the value the test prints.

- [ ] **Step 4: Run to verify they pass**

Run: `go test ./internal/db/ ./internal/uisession/ ./internal/webui/ -run 'Schema|Scoped|RefusedAs|ExpiredSmartwatch|ListedWithScope|EveryAPIRoute|Smartwatch'` and `cd ui && npx vitest run DevicesPanel`
Expected: PASS.

- [ ] **Step 5: Docs and commit**

Update "Smartwatch API" in `docs/web-ui-architecture.md`: drop the "a watch token is still a
full-strength session token" caveat; describe the scope. Commit
`"Smartwatch: watch-only session scope"`.

---

### Task 2: Text shaping and the row type

**Files:**
- Create: `internal/webui/smartwatch_text.go`
- Test: `internal/webui/smartwatch_text_test.go`

**Interfaces:**
- Produces:
  - `const swTitleMax, swSubMax, swBodyMax = 60, 40, 600`
  - `func swText(s string, max int) string` — plain, one line.
  - `func swBody(s string, max int) string` — plain, keeps single line breaks.
  - `func swUnix(ts string) int64` — RFC3339 / RFC3339Nano → Unix seconds, 0 on failure.
  - `func swKind(resourceType, eventType string) string` — `"P"` pr, `"J"` jira, `"S"` slack,
    `"C"` any `ci_*` event type, `"T"` task, `"L"` link, `"?"` otherwise (CI wins over P).
  - `type swRow struct` with JSON fields `id, kind, title, sub, ts, unread, can_mark,
    mark_ts, task_id, cmux_switchable` (Go field `Cmux`; the last four omitempty; `ts` int64;
    `task_id` int64; `mark_ts` the event's stored `ts` string, echoed back on marks).
  - `func swEventRow(ev TimelineEvent) swRow` — title = `swText(ev.Title or ev.TypeLabel, 60)`;
    sub = `swText(resourceLabel + " · " + ev.Author, 40)` (resource label = `ev.ResourceTitle`
    or `ev.ResourceID`; drop the separator when either side is empty); `unread = ev.Unread`;
    `can_mark = ev.CanMarkUnread || ev.Unread` and false for Slack; `task_id` set for
    `resource_type "task"` from `ev.ResourceID`.

- [ ] **Step 1: Write the failing tests** (`t.Parallel()`, table-driven)

`TestSwText`:
| in | max | want |
|---|---|---|
| `"Fix **the** [login](https://x) bug"` | 60 | `"Fix the login bug"` |
| `"line one\n\nline   two"` | 60 | `"line one line two"` |
| `"# Heading\n> quote `code`"` | 60 | `"Heading quote code"` |
| `"<@U123> said *hi* _there_ ~gone~"` | 60 | `"@U123 said hi there gone"` |
| `strings.Repeat("é", 70)` | 60 | 59 × `"é"` + `"…"` (60 runes) |
| `"👍🏽 ok " + strings.Repeat("x", 60)` | 10 | first 9 runes + `"…"`, valid UTF-8 |

`TestSwBody`: `"a\n\n\n\nb\nc"` → `"a\n\nb\nc"`; 700 runes → 600 runes ending `"…"`.
`TestSwUnix`: `"2026-12-01T10:00:00Z"` → 1796119200; nanosecond form parses; `""` → 0.
`TestSwKind`: `("pr","ci_failed")`→`"C"`, `("pr","pr_comment")`→`"P"`, `("jira","x")`→`"J"`,
`("slack","x")`→`"S"`, `("task","task_created")`→`"T"`, `("link","x")`→`"L"`, `("x","y")`→`"?"`.
`TestSwEventRow`: a Slack event with `Unread: true` has `can_mark == false`; a task event with
`ResourceID: "42"` has `task_id == 42`; empty author gives sub without `" · "`.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/webui/ -run 'TestSw'`: FAIL (undefined).

- [ ] **Step 3: Implement** in `smartwatch_text.go`. Markdown stripping is a small ordered set of
  regexps (links `[t](u)`→`t`, Slack `<url|t>`→`t` and `<@U>`→`@U`, emphasis/code/heading/quote
  markers removed) then whitespace collapsing; cutting works on `[]rune`.

- [ ] **Step 4: Run to verify they pass** — same command: PASS.

- [ ] **Step 5: Commit** `"Smartwatch: text shaping and row type"`.

---

### Task 3: Undo store and `POST /undo`

**Files:**
- Create: `internal/webui/smartwatch_undo.go`
- Modify: `internal/webui/server.go` (route; `Server` field `swUndo *swUndoStore`, built lazily like `jobs()`)
- Test: `internal/webui/smartwatch_undo_test.go`

**Interfaces:**
- Produces:
  - `type swUndo struct { ID, Summary string; ExpiresIn int }` — JSON `id, summary, expires_in`
    (seconds the watch should offer it: always 10).
  - `func (st *swUndoStore) put(handle, summary string, restore func() error) swUndo`
  - `func (st *swUndoStore) take(handle, id string) (func() error, error)` — removes the entry;
    errors `errSwUndoGone` (unknown, other session's, or older than 30 s).
  - A restore func returns `unread.ErrCursorMoved` (from `unread.Restore`) or
    `unread.ErrEventChanged` when the state moved on since.
  - `swUndoStore` has `now func() time.Time` (nil = `time.Now`), a mutex and a map; expired
    entries are swept on each `put`.
  - `func (s *Server) swUndos() *swUndoStore`
  - Route `POST /api/smartwatch/undo` `{id}` → `{api_version, undone: true}`; 410 for
    `errSwUndoGone`; 409 when the restore returns `unread.ErrCursorMoved` or
    `unread.ErrEventChanged` (`errors.Is`); 500 otherwise.

- [ ] **Step 1: Write the failing tests** (`t.Parallel()`)

- `TestSwUndoTakeOnce`: `put` then `take` returns the func; a second `take` → `errSwUndoGone`.
- `TestSwUndoExpires`: fake clock; `take` at +29 s works, at +31 s → `errSwUndoGone`.
- `TestSwUndoIsPerSession`: `put("a", …)`; `take("b", id)` → `errSwUndoGone`.
- `TestSwUndoRouteConflict` (HTTP, unsecured `Handler()`): mark resource `pr o/r#1` read
  through t1 with `unread.Mark`, `put` an undo restoring it, then `unread.Mark` again through t2
  (a "browser" write); `POST /api/smartwatch/undo` → 409, cursor still t2.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/webui/ -run SwUndo`: FAIL.
- [ ] **Step 3: Implement.** The session handle comes from `currentSession(r)`; with no
  `Security` (tests), use `""`.
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Docs and commit** — API table row; `"Smartwatch: undo store"`.

---

### Task 4: Items, full-UI links and cmux matching

**Files:**
- Create: `internal/webui/smartwatch_items.go`
- Test: `internal/webui/smartwatch_items_test.go`

**Interfaces:**
- Produces:
  - `type swItem struct { Kind, ID string }` — `Kind` is `"event"`, `"task"` or `"resource"`;
    a resource `ID` is `"<type>:<id>"`, split on the first colon (Slack ids contain colons).
  - `func (s *Server) swResolve(it swItem) (paths []string, link string, err error)` — the
    item's worktree paths in order and its full-UI link (path + query, no host);
    `errSwItemNotFound` for an unknown item, `errSwBadItem` for a bad kind or id.
    - event: `EventByID`; `paths = ev.WorktreePaths`; a task event resolves as its task.
    - task: `tasks.Get`, then `newTaskDTO`; paths = non-archived worktree links' `Worktree`,
      then `Implicit`, de-duplicated in that order (Go twin of `taskWorktreePaths` in
      `ui/src/lib/taskSections.ts`).
    - resource: the `AllResources()` entry with that type and id; paths = its `Worktrees[].Path`.
  - `func swFullUILink(kind string, paths []string, resourceKey, eventID string, taskID int64) string`
    — Go twin of `ui/src/lib/fullUiLink.ts`:
    - task: `<base>?task=<id>`
    - event: `<base>?resource=<key>&event=<id>`, or `/?event=<id>` with no paths
    - resource: `<base>?resource=<key>`, or `/` with no paths
    - `<base>` = `/worktree/<jsEncode(paths[0])>`, or `/` with no paths.
  - `func jsEncodeURIComponent(s string) string` — escapes every byte except
    `A-Z a-z 0-9 - _ . ! ~ * ' ( )`, exactly as JavaScript does.
  - `func (s *Server) swCmuxMatcher() func(paths []string) (cmux.Workspace, bool)` — when
    `!s.cmuxEnabled()` or `listCmuxWorkspaces` fails, a func that always answers false; else
    lists workspaces **once** and answers the first match of the first path that has one
    (`cmux.Match`).

- [ ] **Step 1: Write the failing tests** (`t.Parallel()`)

- `TestJSEncodeURIComponent`: `"/a b/c"`→`"%2Fa%20b%2Fc"`, `"pr:o/r#3"`→`"pr%3Ao%2Fr%233"`,
  `"é&="`→`"%C3%A9%26%3D"`, `"-_.!~*'()"` unchanged.
- `TestSwFullUILink`: task 7 with paths `["/w/a"]` → `"/worktree/%2Fw%2Fa?task=7"`; event `e1` on
  `pr:o/r#3` with paths `["/w/a"]` → `"/worktree/%2Fw%2Fa?resource=pr%3Ao%2Fr%233&event=e1"`;
  same with no paths → `"/?event=e1"`; resource with no paths → `"/"`.
- `TestSwResolve` (real DB via `wdb.OpenAt`, `testgit.Worktree`, `registry.Register`,
  `resources.Add`, `insertEvent`): event → its worktree path and event link; resource
  `"pr:o/r#1"` → same path; unknown event → `errSwItemNotFound`; kind `"x"` → `errSwBadItem`.
- `TestSwCmuxMatcherOff`: `Server{cmuxAvailable: func() bool { return false }, cmuxList: <stub
  that fails the test if called>}` → the matcher answers false and never lists.
- `TestSwCmuxMatcherMatches`: `cmuxAvailable` → true, `cmuxList` returns one workspace whose
  `CurrentDirectory` is the worktree path → the matcher answers it for `[otherPath, wtPath]`.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/webui/ -run 'JSEncode|SwFullUI|SwResolve|SwCmuxMatcher'`: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Commit** `"Smartwatch: item resolution, full-UI links, cmux matching"`.

---

### Task 5: Type filters and `GET /home`

**Files:**
- Create: `internal/webui/smartwatch_home.go`
- Modify: `internal/webui/server.go` (route)
- Test: `internal/webui/smartwatch_home_test.go`

**Interfaces:**
- Consumes: `s.cmuxEnabled()`, `AppUnread`, `AllResources`, `tasks.List`, `newTaskUnreadReader`.
- Produces:
  - `var swTypeFilters []swTypeGroup` — Go twin of `EVENT_CATEGORIES` in
    `ui/src/lib/eventTypeFilter.ts` (pr, jira, task; Slack has none). `swTypeGroup{Source,
    Label string; Items []swTypeItem}`, `swTypeItem{Key, Label string; Types []string}`, keys
    `"<source>.<key>"` (e.g. `"pr.comments"`), labels and types copied verbatim. Group labels:
    `"GitHub"`, `"Jira"`, `"Tasks"`.
  - `func swEventTypes(keys []string) ([]string, error)` — the union of the keys' types, for
    `TimelineQuery.EventTypes`; unknown key → error.
  - `func (s *Server) SmartwatchHome() (swHome, error)`; JSON:
    `{api_version, activity: {unread}, tasks: {open, unread}, resources: {count, unread}, cmux,
    type_filters}` where activity.unread = `AppUnread().Count`; tasks open = not completed in
    `tasks.List(ScopeAll)`, unread = sum of their `UnreadCount` (filled by
    `newTaskUnreadReader(...).fill`); resources count = `len(AllResources())`, unread = how many
    have `UnreadCount > 0`; `cmux = s.cmuxEnabled()`.
  - Route `GET /api/smartwatch/home`.

- [ ] **Step 1: Write the failing tests**

- `TestSwTypeFiltersMatchTheWebUI` (`t.Parallel()`): read `../../ui/src/lib/eventTypeFilter.ts`;
  for each `{ key: "…", label: "…", types: [...] }` entry under `pr:`, `jira:` and `task:`
  (multi-line entries included), assert a matching `swTypeItem` exists with the same label and
  types, and that `swTypeFilters` has no extra items. Failure message: "keep swTypeFilters in
  step with EVENT_CATEGORIES".
- `TestSwEventTypes`: `["pr.ci","jira.status"]` → `["ci_*","jira_status_change"]`; `["nope"]` → error.
- `TestSmartwatchHomeCounts` (`t.Parallel()`, real DB): two followed PRs, one with an unread
  event; one open task, one done task → `resources {2, 1}`, `tasks.open == 1`, `cmux == false`,
  `api_version == 1`, `type_filters` has 3 groups.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/webui/ -run 'SwTypeFilters|SwEventTypes|SmartwatchHome'`: FAIL.
- [ ] **Step 3: Implement.** The TS-reading test uses a regexp over the file text; keep it
  tolerant of whitespace and trailing commas.
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Docs and commit** — API table row; `"Smartwatch: home counts and type filters"`.

---

### Task 6: `GET /activity` (global and per resource)

**Files:**
- Create: `internal/webui/smartwatch_activity.go`
- Modify: `internal/webui/server.go` (route)
- Test: `internal/webui/smartwatch_activity_test.go`

**Interfaces:**
- Consumes: `swEventRow` (Task 2), `swEventTypes` (Task 5), `swCmuxMatcher` (Task 4).
- Produces:
  - `type swActivityQuery struct { UnreadOnly, HumansOnly bool; Types []string; ResourceType, ResourceID, Before string; Limit int }`
  - `func (s *Server) SmartwatchActivity(q swActivityQuery) (swList, error)`;
    `swList{APIVersion int; Rows []swRow; Next string}` (JSON `api_version, rows, next`; rows
    never null).
  - Global: `Timeline(TimelineQuery{UnreadOnly, HumansOnly, EventTypes, Before, Limit})`.
    Per resource (`type` + `id` given): the same query, then keep rows of that resource — fetch
    in rounds of `limit` from `Before` until `limit` rows match or a short page ends it (the
    global timeline has no resource filter). Each row's `cmux_switchable` = the matcher's answer for
    `ev.WorktreePaths`. `next` = the last fetched event's `ts` when the page was full, else `""`.
  - Route `GET /api/smartwatch/activity?unread_only=1&humans_only=1&types=a,b&type=&id=&before=&limit=`;
    `limit` defaults to 20 and is clamped to 50; a bad `types` key → 400; `type` without `id`
    (or the reverse) → 400.

- [ ] **Step 1: Write the failing tests** (`t.Parallel()`, real DB, events via `insertEvent`)

- `TestSwActivityUnreadOnly`: two unread, one read (cursor past it) → 2 rows, newest first, both
  `unread`, `ts` in Unix seconds.
- `TestSwActivityHumansOnly`: a `ci_failed` event and a human `pr_comment` → only the comment
  with `humans_only`.
- `TestSwActivityTypes`: `types=pr.ci` keeps only `ci_*`.
- `TestSwActivityPerResource`: events on `pr o/r#1` and `pr o/r#2`, `type=pr&id=o/r#1` → only #1's,
  even when #2's are newer and fill the first underlying page.
- `TestSwActivityPaging`: 25 events, `limit=20` → 20 rows and non-empty `next`; `before=next` → 5
  rows and `next == ""`.
- `TestSwActivityRoute400s`: `types=nope` → 400; `type=pr` alone → 400.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/webui/ -run SwActivity`: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Docs and commit** — API table row; `"Smartwatch: activity lists"`.

---

### Task 7: `GET /event`, `POST /event-read`, `POST /event-unread`

**Files:**
- Create: `internal/webui/smartwatch_event.go`
- Modify: `internal/webui/server.go` (routes)
- Test: `internal/webui/smartwatch_event_test.go`

**Interfaces:**
- Consumes: `swEventRow`, `swBody`, `swUndos().put`, `swCmuxMatcher`.
- Produces:
  - `func (s *Server) SmartwatchEvent(id string) (swEventDetail, error)` — `swEventDetail`
    embeds `swRow` plus `body` (`swBody(ev.Body, 600)`), `author`, `type_label`, `resource:
    {type, id, title}`. 404 for unknown ids and for `task:` ids (the watch opens task events as
    their task, via the row's `task_id`).
  - Routes `POST /api/smartwatch/event-read` and `/event-unread`, body `{id, ts}` (`ts` = the
    row's `mark_ts`) → `{api_version, unread, undo}`; `undo` present only when the server's
    `EventReadChange.Changed`. The undo restores via `s.RestoreEventRead(id, ts, previous)`.
    Summary text: `"Marked read"` / `"Marked unread"`. Errors map as the browser routes do
    (`/api/event-read`: 400 Slack, 404 unknown, 409 rewritten since `ts`).

- [ ] **Step 1: Write the failing tests** (`t.Parallel()`, real DB)

- `TestSwEventDetail`: body with markdown and 800 runes → plain, 600 runes; `resource.type == "pr"`.
- `TestSwEventDetailTaskEvent404`: `id=task:1` → 404.
- `TestSwEventReadAndUndo`: unread event → `event-read` answers `unread:false` and an `undo.id`;
  `POST /undo` with it → the event reads unread again in `SmartwatchActivity`.
- `TestSwEventReadNoop`: marking an already-read event answers no `undo`.
- `TestSwEventReadSlack400`: a Slack event → 400.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/webui/ -run SwEvent`: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Docs and commit** — API table rows; `"Smartwatch: event detail and marks"`.

---

### Task 8: `GET /tasks`, `GET /task`

**Files:**
- Create: `internal/webui/smartwatch_tasks.go`
- Modify: `internal/webui/server.go` (routes)
- Test: `internal/webui/smartwatch_tasks_test.go`

**Interfaces:**
- Consumes: `swText`, `swBody`, `swCmuxMatcher`.
- Produces:
  - `func (s *Server) SmartwatchTasks() (swList, error)` — open tasks (`tasks.List(ScopeAll)`,
    completed excluded) in master order. Row: `id` = decimal task id, `kind "T"`, `title` =
    `swText(ref + " " + title, 60)`, `sub` = `swText(state · priority · "due <date>", 40)`
    (omit empty parts; due as `2006-01-02`), `ts` = `swUnix(UpdatedAt)`, `unread` =
    `UnreadCount > 0`, `cmux_switchable` from the matcher. No paging (`next` always `""`).
  - `func (s *Server) SmartwatchTask(id int64) (swTaskDetail, error)` — from `s.taskDetail(id)`:
    embeds the row plus `description` (`swBody`, 600), `subtasks_done`, `subtasks_total`,
    `open_blockers` (count), `links` (up to 8 labels: a resource's title or id, a worktree's
    branch), `unread_count`.
  - Routes `GET /api/smartwatch/tasks`, `GET /api/smartwatch/task?id=` (400 bad id, 404 missing).

- [ ] **Step 1: Write the failing tests** (`t.Parallel()`, real DB, tasks via `tasks.Create`)

- `TestSwTasksOpenOnly`: an open and a done task → one row, `kind "T"`, title starts with its ref.
- `TestSwTasksSub`: priority high, due 2026-12-24, state in_progress → sub contains
  `"in progress"`, `"high"` and `"due 2026-12-24"` within 40 runes.
- `TestSwTaskDetail`: two subtasks, one checked → `subtasks_done 1`, `subtasks_total 2`.
- `TestSwTaskRoute404`: `id=999` → 404.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/webui/ -run SwTask`: FAIL.
- [ ] **Step 3: Implement.** Use the state/priority words the web UI shows (check
  `ui/src/components/tasks/` for the labels) so the watch and web UI agree.
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Docs and commit** — API table rows; `"Smartwatch: tasks"`.

---

### Task 9: `GET /resources`

**Files:**
- Create: `internal/webui/smartwatch_resources.go`
- Modify: `internal/webui/server.go` (route)
- Test: `internal/webui/smartwatch_resources_test.go`

**Interfaces:**
- Consumes: `swText`, `swKind`, `swCmuxMatcher`.
- Produces:
  - `func (s *Server) SmartwatchResources() (swList, error)` — every `AllResources()` entry,
    **newest activity first**. Row: `id` = `"<type>:<id>"`, `kind` = `swKind(type, "")`,
    `title` = `swText(custom name, else title, else id)`, `sub` = `swText(status for Jira, PR
    state + CI status for PRs, "thread" for Slack, joined with " · ", plus the first worktree's
    branch)`, `ts` = the resource's newest event time (`MAX(ts)` of its events; 0 when none),
    `unread` = `UnreadCount > 0`, `cmux_switchable` from the matcher over its worktree paths.
  - Route `GET /api/smartwatch/resources`.

- [ ] **Step 1: Write the failing tests** (`t.Parallel()`, real DB)

- `TestSwResourcesNewestFirst`: PR #1 with an event at t1, PR #2 with one at t2 > t1, Jira issue
  with none → order #2, #1, Jira; Jira's `ts == 0`.
- `TestSwResourcesUnread`: only the resource with an unread event has `unread`.
- `TestSwResourcesID`: a Slack resource id containing a colon round-trips through
  `swResolve(swItem{"resource", row.ID})`.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/webui/ -run SwResources`: FAIL.
- [ ] **Step 3: Implement** (one query for the newest event time of every resource, not one per
  resource).
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Docs and commit** — API table row; `"Smartwatch: resources"`.

---

### Task 10: Mark all read (preview + confirm)

**Files:**
- Create: `internal/webui/smartwatch_markall.go`
- Modify: `internal/webui/server.go` (routes; `Server` field `swPreviews`, lazily built like `swUndo`)
- Test: `internal/webui/smartwatch_markall_test.go`

**Interfaces:**
- Consumes: `SmartwatchActivity`'s query rules, `swEventRow`, `swUndos().put`, `unread.Mark`,
  `unread.Restore`, `MarkEventRead`, `RestoreEventRead`.
- Produces:
  - Request scope `swMarkScope{Kind string; Type, ID string; TaskID int64; HumansOnly bool;
    Types []string}`; `Kind`: `"all"` (home: no filters honoured), `"activity"`, `"resource"`
    (type + id), `"tasks"` (every task's events), `"task"` (task_id). Unread-only is implied.
  - `func (s *Server) smartwatchPreview(handle string, sc swMarkScope) (swPreview, error)`:
    1. **Listed** = every unread event in scope after filters (page through `Timeline` with
       `UnreadOnly`, up to 500; scope filtering in Go for resource/task kinds).
    2. **In scope** = the same without `HumansOnly`/`Types`.
    3. Slack events are never listed; they count in `slack_kept`.
    4. Per resource (type, id) among the listed: `through` = the max listed `ts`. If every
       in-scope unread event of that resource with `ts <= through` is listed, the op is a cursor
       move `unread.Mark(type, id, through)` (tasks use resource type `"task"`); otherwise one
       `MarkEventRead(id, ts)` op per listed event.
    5. Stored under a random token for 120 s, per session, in `swPreviewStore` (the same shape
       as `swUndoStore`: mutex, map, `now` seam, swept on each put; `Server.swPreviews()`).
  - `swPreview` JSON: `{api_version, token, total, summary, rows (first 20), more, kept,
    slack_kept}`. `summary` = `"9 GitHub · 4 Jira · 1 task"` (sources in that order, zero
    counts left out); `kept` = in-scope unread − listed − Slack.
  - `func (s *Server) smartwatchMarkAll(handle, token string) (swMarkResult, error)` — runs the
    ops; collects each successful op's restore; one `swUndos().put(handle, "Marked N read", …)`
    restoring all (in reverse order, first error wins); JSON `{api_version, marked, summary,
    undo}`. A partial failure still returns the undo for what landed, plus `error`. Unknown or
    expired token → 410.
  - Routes `POST /api/smartwatch/mark-all/preview` (body = `swMarkScope` JSON, snake_case
    fields `kind, type, id, task_id, humans_only, types`) and `POST /api/smartwatch/mark-all`
    `{token}`.

- [ ] **Step 1: Write the failing tests** (`t.Parallel()`, real DB)

- `TestSwMarkAllPreviewLists`: 3 unread GitHub, 1 Jira → `total 4`, `summary "3 GitHub · 1 Jira"`,
  4 rows, `more 0`, `kept 0`.
- `TestSwMarkAllRespectsHumansOnly`: a PR with a human comment and a newer CI event, preview
  with `humans_only` → lists 1, `kept 1`; confirm → the comment is read and the CI event is
  **still unread** (per-event op, not a cursor move).
- `TestSwMarkAllMovesCursorWhenNothingHidden`: no filters → after confirm, the resource's
  `resource_read_cursor` row equals the newest listed `ts`.
- `TestSwMarkAllNewEventStaysUnread`: preview; insert a newer event on the same resource;
  confirm → the new event is still unread.
- `TestSwMarkAllSkipsSlack`: a Slack unread event → not listed, `slack_kept 1`, untouched.
- `TestSwMarkAllUndo`: confirm then `POST /undo` → everything listed reads unread again.
- `TestSwMarkAllTokenExpires`: fake clock +121 s → confirm answers 410.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/webui/ -run SwMarkAll`: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Docs and commit** — API table rows; "Smartwatch API" section gains the
  filters-respected rule; `"Smartwatch: mark all read with preview"`.

---

### Task 11: Open on desktop and Switch cmux

**Files:**
- Create: `internal/browseropen/browseropen.go` (the platform opener, moved out of `cmd/ui.go`)
- Modify: `cmd/ui.go` (use it; keep `cmux open` inside cmux for `worktree ui`'s own launch)
- Create: `internal/webui/smartwatch_desktop.go`
- Modify: `internal/webui/server.go` (routes; `Server` field `openURL func(string) error`, nil = `browseropen.Default`)
- Test: `internal/browseropen/browseropen_test.go`, `internal/webui/smartwatch_desktop_test.go`, existing `cmd/ui_test.go`

**Interfaces:**
- Consumes: `swResolve`, `swCmuxMatcher`, `s.Port` (the loopback HTTP port; 8475 by default).
- Produces:
  - `func browseropen.Command(url string, inCmux bool, goos string) []string` — `inCmux` →
    `["cmux","open",url]`; darwin → `["open",url]`; linux → `["xdg-open",url]`; else nil.
  - `func browseropen.Default(url string) error` — `Command(url, false, runtime.GOOS)`, started
    without waiting; error when there is no opener.
  - `cmd/ui.go`'s `browserOpenCommand(url)` becomes
    `browseropen.Command(url, os.Getenv("CMUX_WORKSPACE_ID") != "", runtime.GOOS)`.
  - Route `POST /api/smartwatch/open-desktop` `{kind, id}` → `{api_version, opened: true, url}`:
    `url = "http://127.0.0.1:<port>" + link`, opened with `s.openURL`.
  - Route `POST /api/smartwatch/cmux-switch` `{kind, id}` → `{api_version, workspace}` (display
    title): 409 `"cmux is not available"` when `!s.cmuxEnabled()`; 404 when no workspace matches;
    otherwise `cmux.SelectWorkspace(ws.Ref)` then `cmux.Activate()`, as `handleCmuxSelect` does.
  - Bad item → 400; unknown item → 404 (both routes).

- [ ] **Step 1: Write the failing tests**

- `TestBrowserOpenCommand` (`t.Parallel()`): `("u", true, "darwin")` → `["cmux","open","u"]`;
  `("u", false, "darwin")` → `["open","u"]`; `("u", false, "linux")` → `["xdg-open","u"]`;
  `("u", false, "windows")` → nil.
- `TestUIBrowserOpenCommandInCmux` (in `cmd`, serial: `t.Setenv("CMUX_WORKSPACE_ID", "x")`) →
  `["cmux","open",url]` still.
- `TestSwOpenDesktop` (`t.Parallel()`, real DB, `Port: 8475`, `openURL` stub records its
  argument): an event on a followed PR → the stub got
  `"http://127.0.0.1:8475" + swFullUILink("event", []string{wtPath}, "pr:o/r#1", "e1", 0)`.
- `TestSwOpenDesktopUnknown404`.
- `TestSwCmuxSwitchOff409`: cmux disabled → 409, `cmuxList` stub never called.
- `TestSwCmuxSwitchNoMatch404`: `cmuxAvailable` → true, `cmuxList` returns a workspace in
  another directory → 404.

- [ ] **Step 2: Run to verify they fail** — `go test ./internal/browseropen/ ./cmd/ ./internal/webui/ -run 'BrowserOpen|SwOpenDesktop|SwCmuxSwitch'`: FAIL.
- [ ] **Step 3: Implement.** Tests drive cmux through the `Server` seams `cmuxAvailable` and
  `cmuxList`; `cmux.SelectWorkspace` and `cmux.Activate` are only reached on a match, which no
  test here produces.
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Full verification**

Run: `go vet ./... && go test ./... && go test -race ./internal/webui/ && (cd ui && npm test)`
Expected: all PASS, except `internal/setup`'s `TestUninstallKeepsStoreWhenUnlinkFails` when
running as root (it fails on the base branch too; note it, don't fix it here).

- [ ] **Step 6: Docs and commit**

API table rows for both routes; `.claude/CLAUDE.md`: add `browseropen` to the package list and
the smartwatch routes to the `webui` line; design doc: mark milestones 1 and 3's server parts
done. Commit `"Smartwatch: open on desktop and switch cmux"`.
