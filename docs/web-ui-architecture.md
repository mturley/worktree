# Web UI architecture

`worktree ui` starts a local web UI: a Go HTTP server with an embedded React
frontend. This doc maps the current code (Phase 2) so future sessions can
extend it without re-deriving the structure from scratch. If you're about to
touch the UI, read the relevant section below before spelunking the source.

## Overview

- Command: `cmd/ui.go` (`worktree ui`). Flags:
  - `--port` (default `8475`) — HTTP port.
  - `--no-open` — don't auto-open the browser.
  - `--api-only` — serve only the API, no embedded static assets (used by the
    Vite dev server, which proxies `/api` to this).
  - `--local-only` — skip the HTTPS listener for other devices.
    `--api-only` implies it.
  - `--revoke-all-sessions` — delete every login session, then exit.
    Every device must log in again.
- Ports: **8475** production (Go server, serves API + embedded frontend),
  **5175** Vite dev server (`make dev`), which proxies `/api/*` to 8475.
- `runUI` (`cmd/ui.go`) opens the worktree DB (`wdb.Open()`), builds a
  `webui.Server`, starts the in-process poll loop (`srv.StartPolling(2 *
  time.Minute)`), opens the browser (unless `--no-open`/`--api-only`), then
  calls `srv.Start()`, which opens the loopback HTTP listener and, when
  remote access is configured, the HTTPS listener, then calls `srv.Serve`,
  which blocks until either listener stops.

### Authentication and remote access

**Listeners.** `Server.Start` opens plain HTTP on `127.0.0.1:<--port>`,
always loopback, and, when `Security.Remote()` (both `ui.tls` files set,
and neither `--local-only` nor `ui.remote_access_disabled`), HTTPS on every
interface at `ui.https_port`. `ui.remote_access_disabled` (the UI Access
tab's "Enable remote access" switch, and `worktree setup`'s "Keep it
enabled?") turns the listener off while keeping the certificate and
addresses, so turning it back on needs no reissue or CA reinstall. Loopback stays HTTP so cmux
panes and the browser-open path need no certificate trust on this machine.
The HTTPS listener includes loopback because the `.local` name resolves to
127.0.0.1 here. `Start` and `Serve` refuse a nil or incomplete `Security`;
`Handler()` built without one skips the Host and session guards, which is
what in-process tests rely on.

**Guard order** (`Server.wrap`), outermost first:
1. `hostGuard` — the Host header's hostname must be `localhost`,
   `127.0.0.1`, `::1` or a `ui.allowed_hosts` entry. The port is ignored:
   rebinding changes the name, and the port varies between the two
   listeners and the Vite proxy (`Host: localhost:5175`). 400 otherwise.
2. `guardMutations` — JSON content type and same-origin for non-GET.
3. `requireSession` — every `/api/` path except `POST /api/login` and
   `POST /api/smartwatch/login` needs a live session. Smartwatch paths read
   only a bearer token and require scope `smartwatch`; every other path reads
   only the cookie and requires a browser session (scope `""`). It checks the prefix, not the route table, so new routes
   are covered automatically. A refusal is 401 with
   `X-Worktree-Login-Required: 1`; the UI shows the login screen only for
   401s carrying that header, because Slack handlers also return 401 when
   Slack's own credentials fail.

**Smartwatch API** (`smartwatch_api.go`, `/api/smartwatch/*`). For a Pebble
watch app, whose requests come from PebbleKit JS in the Pebble phone app: on
Android a hidden WebView loaded from `file://`, so an opaque origin that can
neither keep the cookie nor pass `guardMutations` (`Origin: null`). These
paths authenticate with `Authorization: Bearer <token>` and never the cookie;
every other path reads only the cookie, so a watch token is refused outside
the prefix and a browser cookie inside it. A watch session also has scope
`smartwatch` (`ui_sessions.scope`, `uisession.ScopeSmartwatch`; browser
sessions have scope `""`), and `requireSession` refuses a session on any
path of the other scope (401 with `X-Worktree-Login-Required: 1`), so a
leaked watch token cannot be put in a cookie and a browser session is no
bearer token. `guardMutations` skips its origin
checks under the prefix (JSON is still required, and `hostGuard` still runs):
forgery needs a credential the browser attaches by itself, and a bearer
header is not one. `POST /api/smartwatch/login {password, device}` answers
`{api_version, token, handle, label}` in the body and sets no cookie; the
session is a `ui_sessions` row of scope `smartwatch` labelled `Smartwatch — <device>`,
listed (with a watch icon, `scope` in `GET /api/sessions`) and revoked in the Devices tab. `GET /api/smartwatch/ping` answers
`{api_version, server_time, label, unread}` (`unread` is `AppUnread`).
`POST /api/smartwatch/undo {id}` takes back a watch's mark: a mark route keeps a restore closure in `swUndoStore` (`smartwatch_undo.go`, a `Server` field, in memory) keyed by the session's handle, for 30 s and one use; the watch offers it for 10 s. A single mark's undo is all-or-nothing: a restore that finds the state moved on (`unread.ErrCursorMoved`/`ErrEventChanged`) is a 409, never a partial rewind. A mark all read's undo restores each entry it can and reports the rest (a 409 naming how many changed since), as the web UI's `undoAll` does.
Mark all read is two calls (`smartwatch_markall.go`): `POST /api/smartwatch/mark-all/preview` reads the scope's unread events through `Timeline` (unread only implied; `resource` scope by the timeline's own resource filter, `tasks` by `resource_types=task` narrowed to the tasks `/api/smartwatch/tasks` lists (`swListedTasks`, for the scope's optional `view`: the Tasks screen's view options, default when absent), one `task` by that plus a filter in Go, since a timeline resource filter of type `task` would mean tasks linking a task) and pins what it lists under a token in `swPreviewStore` (a `Server` field, 120 s, per session, one use); `POST /api/smartwatch/mark-all {token}` marks that set only, so anything newer stays unread; just before each cursor move it re-reads the resource's unread at or before the move and falls back to single-event marks if anything unlisted is there (an event marked unread elsewhere since, or a same-second arrival). **Filters are respected**: a resource's cursor moves (`unread.Mark` to its newest listed `ts`) only when the listed events are all of its in-scope unread up to there; otherwise each listed event is marked on its own (`MarkEventRead`), so events hidden by humans only or a type filter stay unread. Slack events are never listed (`slack_kept`). Every op that lands joins one undo.
The client is `pebble/` (see its README and
`docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md`). On a real
Android phone the WebView's POSTs turned out to pass the forgery guard, but
its cookie was never sent back, so the bearer token is what makes it work;
the guard exemption stays because nothing here controls which headers the
Pebble app's WebView sends. Watches paired before the scope column existed (schema 6) had their sessions deleted by the migration and must log in again. The server API is complete; only the `pebble/` client is still the connectivity spike.

**Sessions** (`internal/uisession`, table `ui_sessions`). The cookie
`worktree_session` is HttpOnly, SameSite=Lax, Path=/, 30-day Max-Age, and
Secure when the login arrived over TLS (`r.TLS != nil`), decided per
request because one server has both listeners. Routes: `POST /api/login`,
`POST /api/logout`, `GET /api/session`, `GET /api/sessions`,
`POST /api/sessions/revoke {handle}`. The Devices tab of the home page's
Settings modal's Devices tab (`DevicesPanel`) lists and revokes sessions
(the modal's other tabs edit config; see "Settings modal").

**Setup** (`internal/setup/uiaccess.go`). Generates `ui.password` if unset
and prints it once. Offers remote access: detects the `.local` name and LAN
IP (`internal/netdetect`), falls back to asking for an IP, writes
`ui.allowed_hosts` (the certificate SANs and the Host allowlist, so they
cannot disagree) and `ui.tls`, and issues `ui-ca.pem`, `ui-cert.pem` and
`ui-key.pem` next to `config.yaml`. On later runs it offers renewal within
30 days of expiry, and a change of addresses. Either one creates a new CA
that must be reinstalled on the phone. `setup --uninstall` removes the
files and clears `ui.tls`/`ui.allowed_hosts`, keeping the password. The
config file is written 0600.

**Launchers.** An external launcher that still passes `--bind` or `--yes`
now fails with an error pointing at `worktree setup`. Remove those flags
from the launch command.

### Detecting an already-running UI

`serverAlreadyListening(port)` (`cmd/ui.go`) is a 200ms TCP dial to
`127.0.0.1:<port>`. `runUI` uses it to avoid an "address already in use"
failure — if something answers, it just opens that URL and exits 0.

The cmux workspace-creation flow reuses the same check via
`runningUIDetailURL(conn, wtPath)`, which on a hit composes
`http://127.0.0.1:8475` + `detailPathForToplevel(wtPath, registry.List(conn))`
— the same registry matcher `runUI` uses for its own auto-open, so
`wdb.Subscriber` canonicalization (symlinked paths) behaves identically in both
places. The resulting URL becomes the first, pinned browser tab of the new
workspace (see `buildWorkspaceURLs` in `cmd/root.go` and `cmux.PinBrowserTabs`).

**The probe is hardcoded to `defaultUIPort` (8475).** `worktree ui` records its
actual port nowhere — no pidfile, no state file — so `serverAlreadyListening`
only ever answers "is anything on the port I was about to use". A UI started
with `--port 9000` is therefore invisible to the workspace-creation flow, which
falls back to its no-UI behavior. Making custom ports work means giving the UI
somewhere to record its port; don't mistake the current check for real
discovery.

## Delivery / embed model

- Root package `web_embed.go`: `//go:embed all:ui/dist` into `EmbeddedWeb
  embed.FS`. `main.go` passes it to the `cmd` package via
  `cmd.SetWebFS(EmbeddedWeb)`, which stores it in `cmd.globalWebFS`
  (`cmd/root.go`).
- `runUI` takes `fs.Sub(globalWebFS, "ui/dist")` and passes that sub-FS as
  `webui.Server.WebFS` (rooted at the dist dir, i.e. `index.html` is at the
  top level of the FS). If `--api-only`, `WebFS` is left `nil` and
  `DevMode: true` so no static handler is registered at all.
- `ui/dist/.gitkeep` is a committed placeholder; `ui/dist/*` (built assets) is
  gitignored (see `.gitignore`: `ui/dist/*` + `!ui/dist/.gitkeep`). This means
  a fresh checkout has no built UI — `hasBuiltUI()` in `cmd/ui.go` checks for
  any file other than `.gitkeep` and errors with "web UI not built. Run 'make
  build-web' first" if missing.
- `make build` runs `build-web` (npm install + `npm run build` in `ui/`) then
  `build-cli` (`go build`), in that order, so the `//go:embed` picks up fresh
  assets. Building the Go binary alone (skipping `build-web`) embeds
  whatever is already in `ui/dist` (possibly nothing but `.gitkeep`).

## Backend structure (`internal/webui/`)

- **`server.go`** — `Server struct { DB *sql.DB; WebFS fs.FS; Port int;
  DevMode bool; Logger *log.Logger; pollInFlight atomic.Bool }`.
  - `Handler() http.Handler` builds a `http.ServeMux`, calls
    `registerAPI(mux)`, and (if `!DevMode && WebFS != nil`) mounts
    `serveStatic` at `/`.
  - `registerAPI(mux)` is the single place all routes are registered — the
    extension point for new endpoints (see table below).
  - `serveStatic` implements SPA fallback: for a non-`/` path, if
    `fs.Stat(WebFS, path)` finds a **real file** (`!info.IsDir()`), it's
    served via `http.FileServer(http.FS(WebFS))`. Otherwise (real directory,
    e.g. `/assets/`, or a missing path, e.g. a client-side route like
    `/worktree/foo`) it falls through and serves `index.html`. The
    `!info.IsDir()` check matters — without it, a directory request would hit
    Go's default directory-listing behavior instead of the SPA shell (this
    was a real bug fixed in Task 9 of the Phase 2 build).
  - `writeJSON(w, status, v)` / `writeError(w, status, msg)` are the shared
    response helpers used by every handler.
- **`worktrees.go`** — `GET /api/worktrees`.
- **`timeline.go`** — `GET /api/timeline` (global) and `GET
  /api/worktree-timeline` (scoped). Also owns `eventEnricher` (see below) and
  `latestEventTSForSubscriber` (used by both `worktrees.go` and `poller.go`).
  Both handlers call `Server.Timeline(TimelineQuery)`, the same method
  `worktree activity` calls from the CLI through a headless `Server`
  (`cmd/headless.go`), so the CLI and the UI share one query, one set of
  filters and the same unread rule.

  **`eventEnricher` is request-scoped by design.** Both timeline handlers
  build one (`newEventEnricher`) and drop it with the response. It holds the
  canonical-subscriber → branch map built once from the registry, plus memos
  of resource titles and worktree attribution. Do **not** promote it to a
  field on `Server`: its contents change when the poller writes
  `watcher_resource_state` and when subscriptions change — including from
  *other processes* (`worktree add`, `worktree resources set-name`, and
  agent-handler shelling out to the CLI all write this same SQLite file), which
  this server cannot observe. At request scope there is nothing to invalidate.
- **`resources_api.go`** — `GET /api/worktree-resources`, enriched from the
  cached `watcher_resource_state` row via `watcherdb.GetResourceState`.
- **`resource_mutate_api.go`** — `POST /api/worktree-resources/add` and `POST
  /api/worktree-resources/remove` (see below). Owns `inferResource`
  (`inferresource.go`), which parses a pasted GitHub PR or Jira issue URL into
  `(type, id)`.
- **`poller.go`** — `StartPolling(interval) (stop func())` (interval loop),
  `pollAll` (polls all active `pr`/`jira` resources), `isWorktreeStale`,
  `POST /api/worktrees/poll` (poll-on-view), and the `pollInFlight`
  atomic-bool guard (`safePollAll`) against overlapping polls.
- **`stream.go`** — `GET /api/stream`, an SSE endpoint.
- **`tasks_api.go`** — the `/api/tasks*` routes, the open-task count helpers,
  and the `tasks_changed` version check; see "Tasks" below.
- **`tasks_detail_api.go`** — the task detail modal's routes (detail, edits,
  links, subtasks, event links, from-event, activity); **`task_timeline.go`**
  — `taskEventToTimeline`, a task event as a `TimelineEvent`. See "Task
  detail API" below.
- **`slack.go`**, **`slack_proxy.go`**, **`slack_sse.go`** — the Slack thread
  view's routes (`/api/thread*`, `/api/slack-*`); see "Slack thread view" below.

## HTTP API surface

All responses are JSON (`application/json`) except `/api/stream` (SSE). Field
names below are the literal Go struct tags — this is the frontend↔backend
contract; `ui/src/api/types.ts` must match it field-for-field.

| Method | Path | Params | Response |
|---|---|---|---|
| GET | `/api/worktrees` | — | `[]worktreeSummary` |
| GET | `/api/timeline` | `archived` (`"true"`/else false), `limit` (1-500, default 100), `before` (RFC3339 ts, exclusive upper bound), `resource_types`, `event_types` (exact event types, or a prefix ending in `*` such as `ci_*`; the Activity subfilters, see `ui/src/lib/eventTypeFilter.ts`), `unread_only` (`"true"`: unread events only), `humans_only` (`"true"`: no bots' or CI events), `mine_only` (`"true"`: only what the user did), `resources` (exact `<type>:<id>` keys, comma-separated, id query-escaped; see "Filters"), `q` (search; see "Search") | `timelineResponse` |
| GET | `/api/worktree-timeline` | `path` (required, worktree path), `limit`, `before`, `resource_type` + `resource_id` (optional, filters to one resource's events; must be supplied together or the request 400s), `resource_types`, `event_types`, `unread_only`, `humans_only`, `mine_only`, `resources` (as the global timeline's), `q` | `timelineResponse` |
| GET | `/api/worktree-resources` | `path` (required) | `[]resourceDTO` (each carries `mine`, as `/api/all-resources` does) |
| GET | `/api/all-resources` | — | `[]allResourceDTO` (every followed resource once, with its worktrees; see "Home page Resources tab"); `archived=true` also appends archived resources (`archived`, `last_followed_by`) |
| POST | `/api/worktrees/poll` | `path` (required) | `{"polled": bool}` |
| POST | `/api/resource-meta` | body: `{type, id, name, description}` | — |
| POST | `/api/resource-read` | body: `{type, id, through_ts}` | `{previous_ts, last_read_ts, cleared_unread?}` — the cursor before (null if none) and after, and any single-event unread marks it cleared, for an undo; 400 unless `through_ts` is RFC3339 (`validThroughTS`: a Slack ts never belongs here) |
| POST | `/api/resource-read/restore` | body: `{type, id, last_read_ts, previous_ts, cleared_unread?}` (what `/api/resource-read` answered) | 204; 409 if the cursor has moved since (see "Undo") |
| POST | `/api/event-read` | body: `{id, ts?}` (`ts` is the row as shown) | `{id, ts, changed}`; `changed` false when it already read as read. 400 for a Slack event, 404 for an unknown one, 409 when the row was rewritten since `ts`. See "Unread" |
| POST | `/api/event-unread` | body: `{id, ts?}` | As `/api/event-read`, in reverse, even behind the cursor; also 400 for an event that can never be unread or that no worktree follows. See "Unread" |
| POST | `/api/event-read/restore` | body: `{id, ts, previous}` (what `/api/event-read` or `/api/event-unread` answered) | 204 |
| GET | `/api/event-text-change` | query: `id` (event id) | `{old_text, new_text}` of a `jira_description_changed` / `pr_description_changed` edit, exactly as stored; 404 when no text was stored for the event. Reads the DB only (`event_text_api.go`), so no watcher-toggle gate. See "Event details modal" |
| POST | `/api/resource-resolve` | body: `{url}` | resolved link metadata |
| GET | `/api/resource-type` | `url` (required) | `{type, id}` or error if unrecognized |
| POST | `/api/worktree-resources/add` | body: `{path, url, related?}` | `resourceDTO` |
| POST | `/api/worktree-resources/remove` | body: `{path, type, id}` | `{removed}` (snapshot for undo, or null) |
| POST | `/api/worktree-resources/restore` | body: `{path, removed}` | 204 No Content |
| POST | `/api/worktree-resources/primary` | body: `{path, type, id, primary}` | 204 No Content |
| POST | `/api/worktree-resources/order` | body: `{path, focus: [{type,id}], related: [{type,id}]}` | 204 No Content |
| POST | `/api/worktrees/delete` | body: `{path, delete_branch, force_directory, force_branch}`; 400 for a missing path | `{job, attached}`: starts a `worktree_delete` job on the path (see "Background jobs"); `attached` is true when one was already unfinished on it |
| GET | `/api/jobs` | — | `{jobs: [job]}`, every visible job, oldest first, never null; a tab's first paint |
| POST | `/api/jobs/answer` | body: `{id, answer}`, `answer` `"yes"` or `"no"` (else 400) | the job after the answer: running again, or the job with `dismissed: true` when the answer ended it; 404 unknown id, 409 when the job is not waiting on an answer |
| POST | `/api/jobs/retry` | body: `{id}` | the job, running again; 404, and 409 unless it is failed or interrupted |
| POST | `/api/jobs/dismiss` | body: `{id}` | 204; 404, and 409 unless the job is finished |
| GET | `/api/worktree-notes` | `path` (required) | `{notes, sync_cmux, updated_at?}`; empty notes when never saved |
| POST | `/api/worktree-notes` | body: `{path, notes, sync_cmux}` | the stored notes plus `cmux_sync` (`off`/`ok`/`skipped`/`failed`) and `cmux_error?`. 404 for an unregistered path, 413 over 64 KB |
| GET | `/api/cmux` | — | `{available, matches: {path: [{ref,title,color,selected}]}}`, matched server-side (symlink-resolving). Polled ~15s by one shared TanStack query. |
| GET | `/api/cmux-groups` | — | workspace groups + `cmux.NamedColors`; fetched only when a create/select modal opens |
| POST | `/api/cmux/select` | body: `{path, ref}` (see handler) | selects a workspace, then always `osascript` activate |
| POST | `/api/cmux/create` | body: `{path, ...}` (see handler) | creates a workspace via `cmux.BuildLayout` from the worktree's current resources |
| GET | `/api/cmux/tree` | `path` (required) | `{available, workspaces: [{id, ref, title, color?, selected, layout?, panes?, error?}]}` for the workspaces matching `path` (same matching as `/api/cmux`); one `cmux tree` per workspace; a per-workspace failure sets `error` instead of failing the request. Each tab in `panes[].tabs[]` carries `unread` (omitted when false). Polled 5s, only while the details card's cmux tab is open. |
| POST | `/api/cmux/rename` | body: `{id, title}` | trimmed-empty title → `clear-name`; replies `{ok, error?}` |
| POST | `/api/cmux/color` | body: `{id, color}` | empty → `clear-color`; else a `cmux.NamedColors` name or `#RRGGBB` (400 otherwise) |
| GET | `/api/cmux/browser-tabs` | — | `{available, tabs: [{workspaceId, workspaceRef, workspaceTitle, workspaceSelected, pane, layout?, surface, url}]}`: every loaded browser tab in every workspace and window, from one `cmux tree --json --all`. `pane` and `layout` (the workspace's splits, omitted if cmux's did not validate) feed the button tooltip's `PaneMiniMap`, which highlights the tab's pane. Backs the detail card's "Switch to open <service> tab" button (`useResourceCmuxTab`, which prefers a tab in the worktree's own workspaces, matched by `workspaceRef` against `/api/cmux`'s `matches`). One page-wide query, polled 5s while a PR/Jira detail card is mounted. Failures degrade to `available: false`. |
| POST | `/api/cmux/focus-tab` | body: `{id, surface}` | select workspace → `focus-panel` → activate; unguarded |
| POST | `/api/cmux/close-tab` | body: `{id, surface, type, title}` | guarded: re-reads the tree, `{ok:false, stale:true}` unless the tab still matches |
| POST | `/api/cmux/move-tab` | body: `{id, surface, type, title, pane, anchor?: {surface, type, title, position}}` | guarded (tab and anchor); same pane → `reorder-surface`, other pane → `move-surface` |
| POST | `/api/worktrees/create` | body: `createWorktreeRequest` (`input`, `repo_root`, the `internal/worktreenew` options, and `workspace_name` / `workspace_group_ref` / `workspace_color` for the cmux workspace step); 400 for a missing `input` or `repo_root`, a Slack URL, or an input that is already a worktree | `{job, attached}`: starts a `worktree_create` job on (repo, input) (see "Background jobs"). A question the runner raises is the job's `needs_answer` state, never an error status |
| GET | `/api/worktrees/default-branch` | `input` (required), `repo_root` | `{branch, error?}` — `worktreenew.DefaultBranch`; empty `branch` for a plain branch name. The modal shows its editable "Branch name" field only when it is non-empty |
| GET | `/api/repos` | — | registry repos, newest worktree first |
| GET | `/api/repo-dotfiles` | `repo` (required) | gitignored dotfiles that repo would copy into a new worktree |
| GET | `/api/stream` | `tab`, `route`, `visible` (all optional; see "Notifications"); `listeners=0` opts out of listening ports | SSE stream (`text/event-stream`) |
| POST | `/api/notify` | body: `{path, type?, id?, on, tab?}` (no type/id = the worktree-wide toggle) | `{ok, mode}`; turning ON sends a test notification. 400 for a link or a half-given resource, 404 for an unregistered worktree or untracked resource |
| GET | `/api/tasks` | `scope` (`all` default, `worktree`, `resource`, `task`), `path` (worktree scope), `type` + `id` (resource scope), `id` (task scope: the one task), `completed=1`, `archived=1` | `[]taskDTO` in master order; see "Tasks" |
| POST | `/api/tasks` | body: `{title, priority?, starred?, path?, type?, id?, after?, before?}`; `path` → Focus worktree link, `type`+`id` → Focus resource link, neither → global | `taskDTO` |
| POST | `/api/tasks/update` | body: `{id, title?, description?, priority?, starred?, due?}` (absent = unchanged; `due: ""` clears) | `taskDTO` |
| POST | `/api/tasks/state` | body: `{id, state}` | `taskDTO`, plus `undo_event_id` when the state changed (see "Undo for tasks") |
| POST | `/api/tasks/move` | body: `{id, after}` or `{id, before}`, exactly one | 204 No Content |
| GET | `/api/tasks/detail` | `id` | `taskDetailDTO`; 404 if missing or deleted. See "Task detail API" |
| GET | `/api/tasks/activity` | `id`, `filter` (`all` default, `task`, `linked`, `resource`), `type` + `rid` (with `filter=resource`; must be a linked resource, else 404), `before` (exclusive ts cursor), `limit` (default and maximum 200) | `{events, next_cursor}` as the timelines: newest first, one page (overfilled with its boundary ts's ties); resource events carry `linked_to_task` |
| POST | `/api/tasks/delete` | body: `{id}` | `{undo_event_id}` |
| POST | `/api/tasks/undo` | body: `{event_id}` | 204; 409 if the change is no longer the current one (including an event already undone or purged, and a task deleted or subtask removed since); 404 only for an event id never issued; 400 for an event that is not undoable |
| POST | `/api/tasks/links/add` | body: `{id, url?, type?, rid?, path?, focus?}`, exactly one of `url`, `type`+`rid`, `path`; a URL resolves with `resourceurl.InferAny` (unrecognised → 400) | `taskDetailDTO` |
| POST | `/api/tasks/links/remove` | body: `{id, kind, type?, rid?, path?}` | `taskDetailDTO` |
| POST | `/api/tasks/links/focus` | body: `{id, kind, type?, rid?, path?, focus}`; a link the task lacks → 404 | `taskDetailDTO` |
| POST | `/api/tasks/links/order` | body: `{id, focus: [target…], related: [target…]}` (target = `{kind, type?, rid?, path?}`) | `taskDetailDTO` |
| POST | `/api/tasks/subtasks/add` | body: `{id, text}` | `taskDetailDTO` |
| POST | `/api/tasks/subtasks/edit` | body: `{subtask_id, text}` | `taskDetailDTO` |
| POST | `/api/tasks/subtasks/check` | body: `{subtask_id, checked}` | `taskDetailDTO`, plus `undo_event_id` when the box changed |
| POST | `/api/tasks/subtasks/remove` | body: `{subtask_id}` | `taskDetailDTO` |
| POST | `/api/tasks/subtasks/order` | body: `{id, ids: [...]}` | `taskDetailDTO` |
| POST | `/api/tasks/blockers/add` | body: `{id, kind, task_id?, url?, type?, rid?, text?}`: `task` takes `task_id`; `resource` exactly one of `url` (`resourceurl.InferAny`; unrecognised → 400) and `type`+`rid`; `other` takes `text`. A cycle → 400 "would create a blocking cycle"; a duplicate is a no-op | `taskDetailDTO`, after `afterTaskWrite` (an already-satisfied blocker comes back resolved) |
| POST | `/api/tasks/blockers/remove` | body: `{blocker_id}`; missing → 404 | `taskDetailDTO` |
| POST | `/api/tasks/blockers/resolve` | body: `{blocker_id, resolved}`; only `manual_resolvable` blockers, else 400 | `taskDetailDTO` |
| POST | `/api/tasks/events/link` | body: `{id, key, snapshot?}`; `ev:` keys rebuild the snapshot server-side, `slack:` keys need a snapshot with a title or body | `taskDetailDTO` |
| POST | `/api/tasks/events/unlink` | body: `{id, key}` | `taskDetailDTO` |
| POST | `/api/tasks/from-event` | body: `{key, snapshot?, path?}`; creates a task from the event | `taskDetailDTO` |
| POST | `/api/task-read` | body: `{id, through_ts}` | `{previous_ts, last_read_ts}` (as `/api/resource-read`); 400 unless `through_ts` is RFC3339; 404 for a missing or deleted task. See "Unread" |
| POST | `/api/task-read/restore` | body: `{id, last_read_ts, previous_ts}` (what `/api/task-read` answered) | 204; 409 if the task's cursor has moved since |
| GET | `/api/task-unread` | `scope` (`all` default, `worktree`, `resource`, `task`), `path` / `type` + `id` / `id` as `/api/tasks` | `[{id, title, count, newest_ts}]`, never null: tasks in the scope (completed and archived included) with unread events, newest unread first; `scope=task&id=` is that task alone, while it has unread events |
| POST | `/api/tabs/presence` | body: `{tab, route, visible}` | 204; 404 for an unknown tab or another session's |
| POST | `/api/tabs/ack` | body: `{tab, notification_id, shown}` | 204; 404 for an unknown tab, another session's, or a notification nobody awaits |
| GET | `/api/update-status` | — | `{available, behind_by, details_url}`; see "Update check" |
| POST | `/api/smartwatch/login` | body: `{password, device?}`; no session needed; origin checks skipped (see "Smartwatch API") | `{api_version, token, handle, label}`; 401 for a wrong password. Sets no cookie |
| GET | `/api/smartwatch/ping` | `Authorization: Bearer <token>` (the cookie is ignored) | `{api_version, server_time, label, unread: {unread, count}}` |
| GET | `/api/smartwatch/home` | bearer | `{api_version, activity: {unread}, tasks: {open, unread}, resources: {count, unread}, cmux, type_filters: [{source, label, items: [{key, label, types}]}]}`; `type_filters` is the server-owned list (`swTypeFilters`, a Go twin of `EVENT_CATEGORIES`, guarded by a test) whose item keys the watch sends back |
| GET | `/api/smartwatch/activity` | bearer; query: `unread_only=1`, `humans_only=1`, `types=pr.ci,…` (item keys from `home`'s `type_filters`; unknown key → 400), `type`+`id` (a single resource; one without the other → 400), `before` (the previous `next`), `limit` (default 20, max 50) | `{api_version, rows: [{id, kind, title, sub, ts, unread, can_mark, mark_ts, task_id?, cmux_switchable}], next}`; `next` is the last fetched event's `ts` while pages come back full, `""` at the end. With `type`+`id` it is that resource's timeline, task events of tasks linking it included, as in the browser. With `task_id` (not with `type`+`id`; 404 for a missing task) it is that task's "Everything" activity (`Server.TaskActivity`, shared with `/api/tasks/activity`), the filters applied in Go to each page, so a page they empty still has `next` |
| POST | `/api/smartwatch/mark-all/preview` | bearer; body: `{kind, type?, id?, task_id?, humans_only?, types?}`; `kind` is `all` (home: filters ignored), `activity`, `resource` (`type`+`id`), `tasks` (the tasks the Tasks list shows under the same view options; body adds `view?`, the list's `view` and `sort`), `task` (`task_id`) or `task_activity` (`task_id`; the task's "Everything" feed); unread only is implied | `{api_version, token, total, summary, rows, more, kept, slack_kept}`: what a mark all read would mark (up to 500), `rows` the first 20 (activity rows), `summary` like `3 GitHub · 1 Jira · 2 tasks`, `kept` the in-scope unread the filters leave out, `slack_kept` the in-scope Slack messages (never marked here). `token` is `""` when `total` is 0. 400 for a bad scope or an unknown type key |
| POST | `/api/smartwatch/mark-all` | bearer; body: `{token}` | `{api_version, marked, summary, undo?, error?}`: marks exactly the previewed set (cursor moves where nothing in scope is hidden, single-event marks otherwise); `undo` covers everything that landed, `error` says some entries failed. 410 for an unknown, used, expired (120 s) or other session's token |
| GET | `/api/smartwatch/undo/preview?id=` | bearer; `id` from a mark route's `undo` | `{api_version, question, total, rows, more}`: what the undo would change (`rows` at most 20, `more = total - len(rows)`), for the watch's confirmation; read-only (`swUndoStore.peek`, nothing consumed). 410 "this can no longer be undone" exactly when `POST /undo` would refuse; 400 without `id`. A mark all read's undo lists the rows its preview listed; a single event mark's lists the event |
| POST | `/api/smartwatch/undo` | `Authorization: Bearer <token>`; body: `{id}` (from a mark route's `undo`) | `{api_version, undone: true}`; 410 when the id is unknown, another session's, used or older than 30 s; 409 when the state moved on since (`ErrCursorMoved`/`ErrEventChanged`); for a mark all read's undo every other entry is still restored and the 409 says how many were not |
| GET | `/api/smartwatch/event` | bearer; query: `id` | `{api_version, id, kind, title, sub, ts, unread, can_mark, mark_ts, task_id?, cmux_switchable, body, author, type_label, resource: {type, id, title}}`; `body` is plain text cut to 600 runes. 404 for an unknown id and for `task:` ids (the watch opens those as their task via a row's `task_id`) |
| POST | `/api/smartwatch/event-read`, `/api/smartwatch/event-unread` | bearer; body: `{id, ts}` (`ts` = the row's `mark_ts`) | `{api_version, unread, undo?}`; `undo` (`{id, summary, action, expires_in}`, for `POST /undo`; `summary` is the toast text, `action` the menu label such as "Mark 12 unread again") only when the mark changed something. Errors as `/api/event-read`: 400 Slack (or never-unread / unfollowed for `event-unread`), 404 unknown, 409 row rewritten since `ts` |
| GET | `/api/smartwatch/tasks` | bearer | `{api_version, rows: [{id, kind: "T", title, sub, ts, unread, cmux_switchable, state?, priority?}], next: ""}`; query `pin_in_progress`, `pin_starred`, `show_completed`, `include_archived` (`1`/`true`/`0`/`false`; defaults on, on, off, off) and `sort` (`priority` default, `state`, `due`, `updated`, `custom`; else 400 `unknown sort`) mirror the web list (`swTaskGroups` ports `buildSections`). Tasks come grouped, unpaged, each non-empty group behind a heading row `{kind: "H", title}` (no id; "In progress", "Starred", "Other tasks", "Completed"; headings only when a pinned group (In progress or Starred) is shown; otherwise none, even with completed shown). Archived gates done tasks only. `title` is `T<id> <title>`, `sub` is `priority · due <date>` (empty parts and a `none` priority omitted; the state word is not in it); task rows also carry `state` (`not_started`, `in_progress`, `done`) and `priority` (`high`, `medium`, `low`, `none`), both omitted when empty, which the watch draws as the row's box and tint; `ts` is `updated_at`; `unread` is the task's own `unread_count > 0` |
| GET | `/api/smartwatch/task` | bearer; query: `id` | the task's row plus `{api_version, description, subtasks_done, subtasks_total, open_blockers, links, unread_count, subtasks, subtasks_more}`; `subtasks` is `[{text, checked}]` in stored order, each text cut to 60 runes and the list to 600 runes of text in all, `subtasks_more` the ones cut; `description` is plain text cut to 600 runes, `links` up to 8 labels (a resource's title or id, a worktree's branch). 400 for a bad id, 404 for a missing task |
| GET | `/api/smartwatch/resources` | bearer | `{api_version, rows: [{id, kind, title, sub, ts, unread, cmux_switchable}], next: ""}`; every followed resource, newest activity first, unpaged. `id` is the raw `<type>:<id>` (split on the first colon, so Slack ids survive), not the UI's URL-encoded key; `title` is the custom name, else the title, else the id; `sub` is Jira status, PR state · CI status, or `thread` for Slack, then the first worktree's branch; `ts` is the newest event time (0 when none), found with one grouped query |
| POST | `/api/smartwatch/open-desktop` | bearer; body: `{kind, id}` (`event`, `task` or `resource`) | `{api_version, opened: true, url}`; opens `http://127.0.0.1:<port>` + the item's web UI link in this machine's default browser (`browseropen.Default`, never `cmux open`; `Server.openURL` is the test seam). 400 for a bad item, 404 for an unknown one, 500 if no opener |
| POST | `/api/smartwatch/cmux-switch` | bearer; body: `{kind, id}` | `{api_version, workspace}` (the workspace's display title); selects the cmux workspace matching the item's worktree and activates cmux. 409 `cmux is not available` when `cmuxEnabled()` is false, 404 when no workspace matches, 502 when cmux fails to select it, 400/404 for a bad/unknown item |
| GET | `/api/link-image` | `url` (required), `type` (required: `favicon` or `preview`) | image bytes or 404 |

### `internal/worktreenew` step semantics

The `worktree_create` job (`webui/jobs_kinds.go`, started by
`POST /api/worktrees/create`) and the `worktree add` CLI both drive
`internal/worktreenew`'s runner, whose step-tracking conventions matter to any
new consumer:

- **`Options.DeclineReset` is distinct from `ResetToPR == false`.** The former
  means "the user was asked whether to reset to the PR and said no"; the
  latter means "not asked yet." Collapsing the two makes the runner re-raise
  the same confirmation forever, and a client that gives up on that loop
  strands a worktree git has already created — on disk, unregistered, holding
  no port range, invisible to the rest of the tool. This field has to be
  threaded through every layer that can answer a confirmation (the CLI
  driver, the request struct a job stores, `answerCreateJob`); it was missed at each of those
  layers once during development.
- **`Options.Branch` is the user's chosen branch for a PR or Jira input.**
  Both surfaces offer `DefaultBranch` for editing (the CLI's "Branch name"
  prompt, the modal's field) and send the result back; it is ignored for a
  plain branch name. A PR's directory stays `pr-<N>-<slug>` whatever the
  branch is called, so a re-run on the same PR still finds its worktree.
- **A step's `pending` status is overloaded.** It means both "in progress
  right now" (a slow step is recorded `pending` when it *starts*, so the CLI
  can show a spinner) and "never reached" (`finish()` pads every unreached
  step as `pending` at the end of a run). The first `pending` step in the
  list during a mid-flow run is the in-flight one; every `pending` step after
  it is genuinely unreached. Any new consumer of the step list must
  disambiguate these two meanings itself — there is no separate flag. The
  job layer is such a consumer: `observedStatus` (`jobs_kinds.go`) turns the
  runner's announcement-time `pending` into the job step's `running`, and the
  steps `Planned()` lists stay `pending` ("not reached"), so a job's steps
  never carry the overload. The same translation applies to
  `internal/worktreedel`'s steps.
- **Nothing replays a request but the job layer.** A confirmation is a
  `needs_answer` job; answering it rewrites the stored request with the flag
  the runner wanted and runs it again (`answerCreateJob`). The modal only
  posts yes or no to `/api/jobs/answer`.
- **`record` replaces an existing step with the same key rather than
  appending**, so the step list is one-entry-per-key by construction. This is
  why a consumer can treat it like a map keyed by step, and why a duplicate
  key from a re-invoked call site can never produce a second entry.

### `worktreeSummary` (worktrees.go)

```
path            string
repo            string
branch          string
on_disk         bool             // os.Stat(path) succeeded
resource_count  int              // len(all resources, primary+related)
primary_count   int              // count where !res.Related
primary_by_type map[string]int   // e.g. {"pr": 2, "jira": 3} — primary only
related_count   int
latest_event_ts string           // "" if no events; from latestEventTSForSubscriber
focus_resources []resourceDTO   // primary resources, enriched; always [] never null
related_resources []resourceDTO // related resources, enriched; always [] never null
notes_search    string           // omitempty; raw note text whenever non-blank, even if `notes` is hidden (search only)
open_task_count int              // open tasks in this worktree's scope; see "Tasks"
```

`focus_resources` lets the home page (and the shared `WorktreeCard`, see
"Frontend structure" below) show each worktree's focus resources — status
icon, title, link — without a second round-trip per worktree. It's built the
same way `handleWorktreeResources` builds a single worktree's resource list
(same enrichment from cached `watcher_resource_state`), filtered to
`!res.Related`, and attached inline on `worktreeSummary`. It is explicitly
initialized to an empty slice rather than left nil, so it always serializes
as `[]` — the frontend can iterate it directly with no null-guard.

`related_resources` carries the RELATED ones the same way, for the same
reason the focus ones travel: the home page's worktree card collapses them
into a `+ N related` row of one brand icon per resource, each previewing
that resource on hover, which needs its type and id. It costs no extra
query — `WorktreeSummaries` already builds these DTOs to compute the
worktree's unread totals. `related_count` and `related_by_type` stay beside
it for callers that only ask "are there any, and of what kind?".

### `TimelineEvent` / `timelineResponse` (timeline.go)

```
timelineResponse { events []TimelineEvent, next_cursor string }

TimelineEvent {
  id             string
  ts             string    // watcher-observed timestamp
  external_ts    string    // source (GitHub/Jira) timestamp, may be ""
  source         string
  type           string    // raw watcher.EventType
  type_label     string    // watcher.EventType(type).DisplayName()
  title          string
  body           string
  author         string
  author_type    string    // "user" | "bot" | "" (watcher_events.author_type); omitempty
  resource_type  string    // "pr" | "jira" | ...
  resource_id    string
  resource_url   string
  resource_title string    // looked up from cached resource_state, "" if unknown
  worktrees      []string  // branch names currently watching this resource
  unread         bool      // omitempty; ts newer than the resource's read cursor (always false for Slack)
  match          {field, snippet}  // omitempty; only when `q` is set: why the event matched
}
```

`next_cursor` is the `ts` of the last event in the page (empty if the page is
empty) — an exclusive "before" cursor for pagination. The frontend follows it:
`useTimeline`'s `getNextPageParam` and the feeds' "Load more" button. A page
holds `limit` events plus every further event sharing the last one's `ts`
(see "Paging and same-ts clusters" below), so it can come back OVERFULL; the
frontend treats only a SHORT page as the end, so that is safe.

Global timeline query notes (`handleGlobalTimeline`):
- Excludes internal event types `watch_started` and `watcher_error`.
- Unarchived (`archived=false`, default): joins through
  `watcher_subscriptions` (`s.deleted_at IS NULL`) so only events for
  currently-watched resources show.
- Archived (`archived=true`): skips that join, showing events for resources
  no longer watched by any worktree too.
- Dedup: an event can join to more than one row in `watcher_event_resources`.
  `collectTimelineRows` dedupes by `e.id` in Go (first row wins, deterministic
  given `ORDER BY e.ts DESC`) so each event appears once. **This is currently
  safe** because watcher writes exactly one resource per event today; see
  "Known deferred items."

Which task events exist: only `task_created`, `task_state_changed`,
`task_deleted`, `task_blocker_resolved`, `task_blocker_unresolved`,
`subtask_checked` and `subtask_unchecked` are recorded (`internal/tasks/events.go`).
Every other edit (title, description, priority, due, star, subtask text or
order, links, event links, adding or removing a blocker) records no event, and
reorders none either, so the feeds and a task's history show only things that
happened to it. A task created already in progress records BOTH, with the same
timestamp: `task_created`, then a `task_state_changed` from `not_started` to
`in_progress` (the later id, so the history reads created-then-started). Its
payload's `prev_started_at`/`prev_completed_at` are empty, so the normal undo
rules take it back to not started with no case of their own. `migrate` deletes existing rows of the eleven dropped types
on every start.

Task events in the feeds (`mergeTaskEvents`): both handlers merge task
events (`tasks.FeedEvents`, converted by `taskFeedRow` →
`taskEventToTimeline`: id `task:<event id>`, source `tasks`,
`resource_type "task"`, `resource_id "<task id>"`) into the watcher page.
- Membership: home = every non-deleted task (regardless of `archived`, which
  governs watcher events only); worktree feed = `tasks.ScopeTaskIDs` of the
  worktree scope; resource-filtered feed = tasks linking that resource.
- Worktrees and archived (`fillTaskWorktrees`): a row names, by branch, the
  worktrees its task belongs to (live worktree links, then `Implicit`), so
  the home feed badges it like a watcher event, and carries the task's own
  `archived` flag. The UI's `isArchivedEvent` reads that flag for
  `resource_type "task"` rather than "no worktrees", which would wrongly
  mark a global task (no links) as archived.
- Filters: `resource_types` accepts `task`, and `event_types` the category
  `task` (every task event type), or exact task event types (`task_*`,
  `subtask_*`, e.g. `task_work_logged`), which narrow the task side via
  `tasks.FeedQuery.Types` (`eventTypeFilter.taskTypes`). A non-empty filter
  excludes task events unless it names them (`taskEventsSelected`). `unread_only` and `q` are
  applied in Go (`matchTaskEvent`: converted title, author — "agent",
  "agent (<session>)" or "you" — and task title), so with
  either set every candidate task event is read rather than `limit`.
- `unread` on a task row: actor is `agent` or `system` (not the user) and `ts` > the task's cursor
  (`unread.Cursors`, missing = "").
- Merge: ts DESC, a tie putting the watcher row first, cut to `limit`, then
  overfilled (below). Both sides apply the same strict `before`, so
  `next_cursor` pages both.
- Paging and same-ts clusters: task `ts` values have one-second resolution,
  so several events can share a `ts`, and a strict `before` would skip the
  rest of a cluster a page boundary cut through. So every page is
  OVERFILLED: after the cut to `limit`, it takes every remaining row, from
  either source, whose `ts` equals the last kept row's. For that, each side
  brings its whole boundary cluster: the global watcher query re-reads
  `e.ts = <boundary>` with the same filters when its page is full; the
  worktree scan keeps scanning while rows tie; the task side re-reads with
  `FeedQuery.AtTS` when its `LIMIT` was hit (and with `unread_only`/`q` it
  reads everything anyway). The watcher-only path overfills the same way.
  Pinned by `TestTimelinePagingSameTSTaskCluster` and
  `TestTimelinePagingSameTSWatcherTaskTie`.

**Tasks in the feed UI.** The source filter has a "Tasks" entry
(`resource_types=task`). It narrows only the feed: resource lists and
worktree cards ignore it, because no resource has type `task` and the lists
would empty. The `task` event category exists (`event_types=task`) but
`categoriesFor` (`lib/eventTypeFilter.ts`) hides a single-category bar, as for
Slack, so nothing in the UI sends it. A task event's row shows its task chip
even in a single resource's feed (`showResource={false}`). Task rows carry
their own per-task unread flag, so `TimelineFeed` draws the unread divider
only when the unread rows are a contiguous prefix of the feed; otherwise the
per-row marks alone show what is unread.

### `resourceDTO` (resources_api.go)

```
type    string    // "pr" | "jira"
id      string
url     string
primary bool      // !res.Related — see "Focus vs primary" below
open_task_count int // open tasks linking this resource, always sent; see "Tasks"
blocks_count    int // open tasks this resource blocks (unresolved blockers), always sent

// enriched from cached watcher_resource_state (omitempty; absent if never polled):
title                     string    // PR title or Jira summary
state                     string    // PR: open/closed/merged
review_decision           string    // PR
ci_status                 string    // PR
new_commits_since_review  bool      // PR
mergeable                 string    // PR: CONFLICTING | MERGEABLE; absent when unknown
author                    string    // PR author
reporter                  string    // Jira reporter name; omitempty (search only)
status                    string    // Jira status
priority                  string    // Jira
priority_icon_url         string    // Jira; via /api/jira-icon
issue_type                string    // Jira
assignee                  string    // Jira
labels                    []string  // Jira
updated_at                string    // resource_updated_at, RFC3339

// user-set per-resource overrides (omitempty; absent if never set):
custom_name               string
custom_description        string

// unread state (omitempty; absent when nothing is unread):
unread_count              int       // events newer than the resource's read cursor
unread_through_ts         string    // ts of the newest of those events (same snapshot); never for Slack
```

`custom_name`/`custom_description` come from the watcher library's
`watcher_resource_meta` table (keyed `(resource_type, resource_id)`, added in
**v0.2.8**), not from `watcher_resource_state` — they're user-authored
overrides, not polled/cached upstream data. `POST /api/resource-meta` (body
`{type, id, name, description}`) upserts a row via
`watcherdb.SetResourceMeta`; `Load`-time resource decoration
(`internal/resources`) reads it back, and `handleWorktreeResources` populates
these two fields on the DTO whenever a row exists for that resource.

`enrichResourceDTO` reads `watcherdb.GetResourceState(db, type, id)`, parses
`StateJSON` defensively (comma-ok type assertions on every field), and
degrades to an unenriched DTO (all enrichment fields empty) if the resource
was never polled (`GetResourceState` returns `nil, nil` — expected, not
logged) or the cached JSON is malformed (also not logged). A genuine DB error
from `GetResourceState` **is** logged via `s.Logger`.

### Add/remove resource (`resource_mutate_api.go`)

`POST /api/worktree-resources/add` — body `{path, url, related?}`. Infers
`(type, id)` from `url` via `inferResource` (shared with the CLI's URL
matching; the PR id format is load-bearing — a UI-added PR must produce the
same id shape as `cmd/root.go`'s `worktree add <pr-url>` so cached
`watcher_resource_state` rows line up). On success: creates the subscription
via `resources.Add`, then best-effort inline-enriches it by calling
`s.pollOne` synchronously (same per-type dispatch as the background poller)
so the response DTO already has title/state/etc. instead of waiting for the
next 2-minute poll tick, then returns the built `resourceDTO`. 400s on
missing `path`/`url` or an unrecognized URL (`inferResource` returns
`ok=false`); 500 if `resources.Add` fails.

`POST /api/worktree-resources/remove` — body `{path, type, id}`. Hard-deletes
the resource via `resources.RemoveWithSnapshot` (removes the
`watcher_subscriptions` row, clears the `worktree_primary` flag and the
resource's notify toggle) and returns `{removed}`: a `resources.Removed`
snapshot of what it took (type, id, URL, group, 0-based index in that group,
and the resource's own notify toggle), or `null` when the worktree wasn't
following it. 400s on any missing field; 500 on a remove error. There is no
soft "Unwatch" (keep history, stop polling) in this UI yet — Phase-5 soft-stop
semantics are still unsettled, so remove is intentionally the only control
exposed.

`POST /api/worktree-resources/restore` — body `{path, removed}`, the snapshot
remove returned. The undo for an unfollow: `resources.Restore` follows the
resource again (`resources.Add`), places it at its old index in its old
group (clamped to the group's end if the group has shrunk; the other cards
keep their relative order), and turns its notify toggle back on if it was on.
Custom name/description and the read cursor are per resource and survive the
unfollow untouched, so they need no restoring. Safe to repeat. 204 on
success; 400 on a missing path/type/id or a path that isn't a worktree.

The UI unfollows from two places — the detail card's red trash icon and the
Unfollow button in a list card's drag-handle hover menu, which confirms in
place — both through `useUnfollowResource`, which shows an undo toast
(`showUndoToast`) whose Undo posts the snapshot to restore.

## Resource card ordering

The worktree detail page's resource cards are user-orderable within the Focus
and Related groups, and the order is stored server-side so it follows the user
between devices and shows up in the CLI listings too.

**Storage.** One nullable `sort_order` column on `worktree_primary`, the table
that already holds this worktree's opinion about a resource. Group and rank
change together, in one row, in one transaction — which is the whole point,
since a rank only means anything relative to the other members of its group.

**NULL means "never placed by hand"**, and `resources.Load` sorts unranked
rows *after* ranked ones (tie-broken by subscription `created_at`, as before).
Three things fall out of that, all deliberate:

- an upgraded database looks exactly as it did until the user drags something,
  so the migration needs no backfill;
- a newly followed resource lands at the bottom of its group with no rank
  written at all;
- `Load` also puts Focus before Related, because per-group ranks only read
  correctly if the groups stay apart. This changed the CLI's flat listing
  order (`worktree info`, `worktree resources list`) to match the web UI's.

**Two ways to change groups, on purpose different:**

| Path | Lands | Owner |
|---|---|---|
| Focus/Related toggle (web, CLI, agent-handler) | bottom of the new group | `resources.SetPrimary` → `setGroupAndPlace` |
| Cross-group drag (web UI) | exactly where it was dropped | `resources.SetOrder` |

A drag states a position; a toggle does not. `resources.Add` re-adding a
tracked resource with the other flag counts as a toggle, since `Add`
overwrites `is_primary`. Re-setting the group a resource is already in is a
no-op for order — the UI fires the toggle with no confirmation step, so a
repeat must not shuffle anything.

**The endpoint is declarative:** `POST /api/worktree-resources/order` states
the full membership of both groups rather than a single move. It is therefore
idempotent and replayable, and two devices dragging at once resolve to
last-writer-wins instead of to an ambiguous relative move. `SetOrder` is
forgiving about a client whose view is behind: a tracked resource named in
neither list keeps its group and is appended to that group's end, and a key
that is not tracked at all is ignored rather than failing the whole reorder.

**Frontend.** Every card carries a grip handle at all times — no mode, no
hint text. Each is a `SortableResourceCard`, which wraps the ordinary
selectable `ResourceCard` and passes the handle in through its `dragHandle`
prop. Only the handle starts a drag (it is the sortable's activator node), so
the rest of the card behaves exactly as it always has:

- **Click** anywhere but the handle selects. A drag needs 4px of travel on the
  handle, so pressing it and letting go is not a drag either.
- **Touch** needs no long press: a swipe that starts anywhere but the handle
  still scrolls the page. `touch-action: none` sits on the handle alone, which
  is what lets a touch drag start there without the browser claiming the
  gesture as a scroll.
- **Keyboard** reordering works, because the handle is a real button *beside*
  the card's select button rather than a wrapper around it, so dnd-kit's
  `attributes` can go on it: Space/Enter picks the card up, arrows move it,
  Space/Enter drops it.
- **The click after a drop:** the dragged card follows the pointer, so the
  release can land on it and the browser clicks it. dnd-kit's pointer sensors
  already swallow that click (a capture-phase listener on `document`, armed
  only once a drag activates and removed 50ms after it ends), so there is no
  suppression of our own. The test for it runs on fake timers for that reason:
  on real ones the listener outlives the test and eats the next test's click.

**The handle's hover menu.** Hovering a grip opens a small menu: the "Drag to
reorder" hint, Move to top / Move to bottom (`moveToEdge` — within the card's
own group, never reclassifying), and the same Focus/Related switch as the
detail card. A reclassification there is shown at once as the bottom of the
new group, matching what `resources.SetPrimary` will do server-side. It is a
controlled `Popover`, not a `Tooltip` (never interactive) and not a
`HoverCard`, because of what it has to guarantee — all of it measured in a
real browser, where jsdom's geometry-free hover had passed every version:

- **Reachable.** The pointer crosses a gap between handle and menu that
  belongs to neither, and the menu closes if it lingers there past the close
  delay. Mantine's defaults (12px gap, 150ms) lost the menu on a slow,
  deliberate move; the gap is now 4px plus the arrow, and the grace 400ms.
- **One at a time.** Adjacent cards' menus overlap, and moving to the next
  handle left both open — a lingering menu over its neighbour's could catch
  a click meant for it. `HoverCard.Group` would fix this, but Mantine 7 does
  not export it, so `useHoverMenu` keeps a single open id for the whole list:
  a 300ms delay to open, instant switching while one is already open.
- **Out of the way of a drag.** Picking a card up closes any open menu at
  once, and none opens until the drag ends.

**Dragging between groups** follows dnd-kit's multiple-containers pattern.
Each group is its own `SortableContext`, and a sortable only opens a slot for
cards that belong to its context — so the moment a dragged card is over the
other group, `onDragOver` moves it into that group's list
(`crossGroupPreview`), and the target group animates a slot open just as the
source group does. The drop then only has a within-group move left to make.
Three supporting pieces, each there for a reason:

- `crossGroupPreview` places the card before or after the hovered card by
  comparing their vertical centres, which is the only way to reach the
  bottom of a group (`applyDrag`'s `placement`). Within a group, arrayMove
  semantics still apply, matching what the sortable strategy previews.
- `resourceCollisions` aims at cards, never at a non-empty group container:
  a container spans its cards, so its centre sits among them and can win
  `closestCenter`, leaving no card to land next to. An empty group under the
  pointer wins outright, since it has no card to aim at.
- For one frame after each cross-group move, collision reports the dragged
  card itself ("stay put"). The move shifts the layout under the pointer,
  and without the hold the collision can resolve straight back to the group
  the card just left, bouncing it.

The drag's starting list is kept, so Escape restores any trip into the other
group, and a drop back where the card started saves nothing.

**Auto-scroll is off** (`autoScroll={false}`). Left on, a short drag scrolled
the page to its bottom and then ran away with the sticky list column: the
dragged card's `transform` pushes it past the column's bottom, which inflates
the column's scrollable area, so auto-scroll kept chasing it (measured:
`scrollTop` 858 in a column whose real maximum was 137) before snapping back
on drop. Programmatically scrolling a sticky overflow container under a
transformed element is also what desynced WebKit's hit-testing from its
painting — every button's clickable area drawn ~20px from where it was hit,
until something forced a repaint. The lists fit on screen; the wheel still
scrolls during a drag if one ever doesn't.

Groups are `useDroppable` containers as well as lists, so a card can be
dragged into an empty group; an empty group only renders, as a drop zone,
while a drag is in progress. `ui/src/lib/resourceOrder.ts`'s `applyDrag` holds
all the list arithmetic as a pure function, keeping the dnd-kit wiring thin.

Each drop persists immediately (the call is idempotent, so there is no unsaved
state for a closed tab to lose). The optimistic list wins over the `items` prop
for as long as it is set, which stops a background refetch from yanking the
list mid-drag or snapping it back before the save lands. It is cleared by the
first `items` change with no drag or save in flight — in practice, the refetch
each save triggers once it settles. A failed save reverts it and shows an
inline alert.

Frontend: `api.addResource`/`api.removeResource` (`ui/src/api/client.ts`).
Three UI entry points all call these and then refetch via
`useWorktreeDetail`'s `resources.refetch()` (passed down as `onChanged` /
`onRemoved`) rather than optimistically patching local state:
- The Overview tab's "Add resource" button (`ResourceList.tsx`), which opens
  the shared **`AddResourceModal`** (see below).
- The remove control (`RemoveControl` in `ResourceCard.tsx`) — a `×` behind a
  `Popover` confirm step, with its own inline error feedback if
  `removeResource` fails.

  **Placement (Phase C):** the remove control appears only on the *detail*
  side, never on the selectable cards in the resource list — with list cards
  clickable-to-select, a per-card `×` was noise and an easy mis-click. So it
  renders when `ResourceCard` has `variant="detail"`, and for a Slack thread
  (which has no detail `ResourceCard`) `SlackThreadPane` injects the same
  `RemoveControl` into `ThreadView`'s header card via its `headerAction` slot.
  Without that slot a Slack thread would be the one resource type you could
  not remove from the UI.
Slack threads are added through that same "Add resource" button —
`inferResource` recognizes Slack thread URLs. (Phase B removed the Slack
tab's separate `+` button along with the tab; since the resource list is now
the whole page body rather than one tab of two, the button is always visible.)

**`AddResourceModal` (`ui/src/components/AddResourceModal.tsx`)** — the single
add-resource dialog used by the worktree detail page's resource list. It prompts
for:
- a URL (PR, Jira, or Slack),
- **Focus vs Related** via a `SegmentedControl` (default Focus; `defaultRelated`
  prop flips the default) with a dimmed helper line — this maps to the
  `related` flag on `POST /api/worktree-resources/add` (Focus → `related:
  false`, Related → `related: true`), i.e. the backend `primary`/`Related`
  distinction. **This is why the "Focus/Related" choice exists in the UI at
  add time** (previously the inline box could only add as Focus).
- optional **Name/Description**, revealed only when the URL contains
  `slack.com`. On submit, after `addResource` succeeds, these are persisted via
  `api.setResourceMeta({type, id, ...})` using the returned DTO's `type`/`id`
  (no client-side URL parsing). Shows an inline error `Alert` and stays open if
  `addResource` rejects (e.g. unrecognized URL).

### Delete worktree (`worktree_delete_api.go`)

`POST /api/worktrees/delete` — body `{path, delete_branch, force_directory,
force_branch}`. It validates the path and starts a `worktree_delete` job
(`{job, attached}`); see "Background jobs" for what happens next, and
"Frontend structure" for why the trash control hands that job straight to the
root-mounted `JobModalHost` instead of showing it itself.

**Deletion is multi-phase.** `internal/worktreedel` owns the sequence and both
the CLI and the job drive it, so they cannot drift. git may refuse to remove
the directory, and may refuse to delete an unmerged branch; each refusal parks
the job in `needs_answer` with a question naming the step
(`deleteQuestion{key}`: `remove_directory` or `delete_branch`) — "git wants
confirmation" and "the delete broke" must stay distinguishable. There is no
server-side session: granting a force replays the job's whole request with
`force_directory` / `force_branch` set (`answerDeleteJob`), so every step is
idempotent and already-done work reports as `skipped`. A delete that reports a
failed step fails the job even when the run itself returned no error
(`runDeleteJob`), because the runner carries on past a failed cleanup step.

Two further rules the sequence depends on:

- **`remove_directory` failure aborts the run and leaves the registry row
  intact.** Unregistering a worktree still on disk would strand it — invisible
  to the tool but still holding its port range. Other failing steps (cleanup)
  do not abort.
- **Branch deletion is opt-in on both surfaces**: the UI checkbox starts
  unchecked and the CLI prompt defaults to no. Removing a worktree destroys
  nothing a branch does not still hold, so the branch is never deleted without
  an explicit yes.

### Background jobs (`internal/jobs`, `jobs_kinds.go`, `jobs_api.go`)

Creating and deleting a worktree are **jobs**: the server runs them in a
goroutine of its own, so closing the tab, reloading, or a machine that sleeps
mid-run cannot strand a worktree half-made or half-removed with nobody
watching. (A job is not a task: tasks are the to-do items in "Tasks".)
`POST /api/worktrees/create` and `/delete` only validate and start one; every
tab then follows it through the stream's `jobs` / `job` events (see "SSE").
`GET /api/jobs` is a plain read of the same list, for callers that are not a
tab.

**Model (`internal/jobs/job.go`).** A `Job` has an `id`, a `kind`, a `title`,
a `target`, a `state`, an ordered `steps` list (never null), a `question` (null
unless `needs_answer`), a `result` (null until a kind sets one), an `error`,
and RFC3339Nano `created_at` / `updated_at` / `finished_at`. Its stored
`request` and the `pid` of the server that runs it are never sent to a client.
States: `running`, `needs_answer`, `succeeded`, `failed`, `interrupted`; the
last three are *finished*. A step is `{key, label, status, detail?}` with
status `pending` (not reached), `running` (in flight), `done`, `skipped`,
`failed` or `needs_force`. Rows live in the worktree DB's `jobs` table
(`db.migrate`, schema version 5); `store.go` is its only reader and writer.

**The manager (`manager.go`) is per-`Server`**, built on first use by
`Server.jobs()` (the same lazy pattern as the other hubs, since `Server` is a
bare struct literal in `cmd/ui.go` and every test) with both kinds registered
and `Logf` set to the server's logger. `Logf` exists for the failures nobody
can be told about: a job's goroutine has no caller to return a save error to.
Ordering rule: `Start`, `Retry`, `Answer` and dismissal write the DB first and
publish only if it accepted the change, so a client is never told about a job
whose row does not exist; a step or outcome that the DB refuses is still
published (the work did happen) and logged. An outcome is retried a few times
first (`outcomeSaveAttempts`, `outcomeSaveBackoff`), because unlike a step it
has no later save to correct it. One mutex guards the saves, the
publishes and the snapshots, which is what makes `Subscribe` atomic: it
returns the visible jobs and a change channel taken under that lock, so no
change falls between the snapshot and the first change. A subscriber more than
64 changes behind has its channel closed; the stream handler then returns and
the tab reconnects onto a fresh snapshot. A kind that panics becomes a failed
job rather than taking the server down.

**One unfinished job per (kind, target).** `Start` returns the job already
`running` or `needs_answer` on the same kind and target with `attached: true`
instead of starting a rival. A create's target is `repo_root\x00input` (a NUL
cannot occur in a path or a branch name, so no pair collides); a delete's is
the path.

**Kinds.** A `jobs.Kind` is `{Name, Plan, Run, Answer}`: `Plan` lists every
step a run will show (all `pending`), `Run` executes the stored request and
calls `report` to upsert a step by key, and `Answer` turns a yes/no into the
request to replay. The kind names `worktree_create` and `worktree_delete`
are stored in rows and sent to the browser, so they are fixed.

Contracts a kind must honour:

- `Plan` and `Answer` are called under the manager's lock, so they must be
  pure and quick (no DB, no network, no calls back into the manager).
- `Run` must be replay-safe: every answer and every "Run again" runs it from
  the top on the stored request, so already-done work has to report `skipped`.
- `Answer` returns `(next, end, err)`. With `end=true` the job is dismissed
  and nothing runs; otherwise `next` replaces the stored request and the job
  runs again.
- An `Outcome`'s `Result`, when non-nil, is kept on the job. Create sets
  `{path, branch}` (`createResult`), which the toast's and modal's "Open
  worktree" navigate to; delete sets none.
- When a run parks (`needs_answer`) or ends, any step still `running` becomes
  `pending`.

**Adding a kind** is: the `jobs.Kind` in `jobs_kinds.go`, registered in
`Server.jobs()`; a start route that validates the request and calls
`startJob(w, kind, title, target, request)`, which is where the title and the
dedupe target are chosen (`handleCreateWorktree`, `handleDeleteWorktree`), and
its entry in the route table in `server.go`; a modal that uses `useModalJob`,
with a branch for the kind in `JobModalHost.tsx` (a kind with no branch there
opens no modal, and its toast is all there is); a `HEADLINES` entry per
question key in `JobToasts.tsx`;
and, if the kind leaves a `result`, the toast's `resultPath` rule, which
today reads `result.path` of `worktree_create` only. The manager, the
`/api/jobs*` routes, the stream, `worktree jobs` and `JobStepper` need no
change.

**What yes and no mean (`answerCreateJob`, `answerDeleteJob`).** Every answer
is a flag set on the whole stored request, which the job then replays from the
top; there is no server-side session.

| Kind | Question key | Yes | No |
|---|---|---|---|
| create | `reuse_branch` | replay with `reuse_branch` | the job ends: it is dismissed, nothing runs |
| create | `reset_to_pr` | replay with `reuse_branch` and `reset_to_pr` | replay with `reuse_branch` and `decline_reset` (so it is not asked again) |
| delete | `remove_directory` | replay with `force_directory` | the job ends: nothing may be unregistered while its directory is still on disk |
| delete | `delete_branch` | replay with `force_branch` | replay with `delete_branch` off, so the rest of the cleanup still completes |

**Finishing, expiry, dismissal.** A `succeeded` job with no failed step is a
*clean success*: the manager dismisses it itself after `SuccessTTL` (10s). A
success with a failed step (the cmux workspace step can fail without failing
the job), a `failed` and an `interrupted` job stay until someone acts: `retry`
(failed or interrupted only; the stored request runs again on the same job) or
`dismiss` (finished jobs only). A `needs_answer` job stays until it is
answered; neither `retry` nor `dismiss` applies to it. Dismissing deletes
the row, then publishes the job once more with `dismissed: true`, which every
tab removes. A wrong-state call is 409, not 400: the request was well formed,
the job simply moved on, which is what a second tab acting on a stale view
looks like.

**`Recover`** runs once at server start (`cmd/ui.go`, before anything can
start a job). A row left `running` by a dead server becomes `interrupted`, and
its in-flight step becomes `failed` with the detail "interrupted: the server
stopped"; a clean `succeeded` row is deleted, since its expiry timer died with
the old server. `needs_answer` and finished rows are kept as they are.

**Orphans heal themselves.** A row that says `running`, carries *this*
process's pid, and has no entry in the manager's `exec` map is a job nothing is
running: the shape left behind when an outcome's save failed for good, or when
`Recover` could not finish. `healLocked` rewrites it as `interrupted`, exactly
as `Recover` does, and publishes it — in `Start` (which then begins a fresh job
rather than attaching), `Dismiss`, `Retry`, `Visible` and `Subscribe`'s
snapshot. Without it such a row would read "running" after every reload, no
`dismiss` or `retry` would be allowed on it, and its target could never be
created or deleted from the UI again.

**The cmux workspace step.** When the create request has a non-blank
`workspace_name`, `Plan` appends a `cmux_workspace` step and `runCreateJob`
runs it after the runner succeeds (`runCmuxWorkspaceStep`). It lives in the job
rather than in `worktreenew` so `worktree add` is unchanged, and on the server
rather than in the browser so closing the page cannot lose it. It never fails
the job: the worktree stands either way. It is `skipped` when cmux features are
off or `findCmuxWorkspace` (`cmux_api.go`: the workspace list plus
`cmux.Match`) already finds a workspace for the path, which makes a replay
leave an earlier run's workspace alone; a failed lookup does not skip, since
creating is what was asked. Otherwise `createCmuxWorkspace` (shared with
`/api/cmux/create`) builds it from the worktree's resources as they are then.

**Refusing to stop (`stop.go`, wired in `cmd/ui.go`).** `GuardStop` handles
SIGTERM and SIGINT. With no job executing it ends the process; with one
executing it logs "refusing to stop" and stays, and a second signal within 5s
(`stopForceWindow`) logs "forced stop" and ends it, leaving the job to be
recovered as `interrupted`. Jobs have no time limit and cannot be cancelled,
so that second signal is the deliberate way to stop a refusing server, and it
needs no pid. Only jobs executing in *this* process count (`Manager.Running`),
not rows.

Both endings go through the injected `die(sig)`, which **ends the process the
way the signal would have**: the production one (`dieBySignal` in `cmd/ui.go`,
kept out of `internal/webui` so its tests can never send a real signal) resets
the handler and re-sends the signal to itself, falling back to `os.Exit(1)`.
The shell therefore still sees 143 for a SIGTERM, which is what anything
supervising the server reads to tell a stop from a crash — and what decides
whether it is restarted after an install.

**`worktree jobs` (`cmd/jobs.go`)** reads the unfinished rows straight from
the DB, with no server or login. It opens with `OpenRead`, and on
`ErrSchemaBehind` falls back to `OpenReadAnyVersion` — the same read-only
handle without the version check (`internal/db`). A schema older than this
binary's says nothing about the `jobs` table, which may well hold a job in
flight, and `jobs.Unfinished` copes with the table being absent; reporting "no
jobs" because a migration is pending is how `make install` would come to kill
a busy server. A job is *live* when its state is `running` and its recorded
server pid is alive. `--running` keeps only live jobs; `--json` is
`{schema_version, jobs[]}` with `live` and `current_step`. It exits 0 whether
or not there are jobs, and with no database at all; a database it cannot read
is an error.

**`make install` and the force window.** `stop-running` depends on `build`,
passes `NONINTERACTIVE` through, and (`scripts/stop-running.sh`) asks the
freshly built `bin/worktree jobs --running` before it signals anything. Only
PIDs whose executable (found with `lsof`) is exactly the file being replaced
are ever signalled. If a job is running it prints the jobs and asks `[A]bort,
[R]etry, [F]orce?`; under `NONINTERACTIVE=1` it aborts instead, and with no
terminal to ask on it says so and aborts. If the checker itself cannot run,
that counts as busy and asks, never as idle: a wrong guess kills a job in
flight. Retry looks again; Force sends SIGKILL, and the job comes back
`interrupted` with a working "Run again".

**`-KILL` is only ever sent because somebody chose Force.** A server that is
still alive after its SIGTERM goes to the same question, whether the checker
names a job or not: an idle server exits at once, so a survivor is either
refusing (a job started in the gap) or hung, and from outside there is no
telling which. With no jobs to list, the question shows "(the server did not
stop after SIGTERM)". `NONINTERACTIVE=1` therefore aborts a hung server's
install rather than killing it. Because the server treats a second signal
inside its 5-second window as "force", the script waits that window out before
ever sending a second SIGTERM, so the installer never trips it by accident.

The question is read from a terminal opened once and kept on fd 3, so a second
question in one run reads the next answer rather than the first again. The
`STOP_RUNNING_TTY` override that points that terminal at a file belongs to
`scripts/stop-running_test.sh`; the Makefile clears it (`env -u`) so a stray
export in a shell cannot answer the question on the user's behalf.

**Dev restarts must kill outright.** `.air.toml` sets `send_interrupt =
false`: air's default is to send SIGINT and wait, which a busy server refuses,
so a Go edit would hang the restart. Killing outright leaves the job
`interrupted`, to be recovered on the next start.

### Worktree notes (`internal/notes`, `worktree_notes_api.go`)

Free-text notes per worktree, edited in the detail card's Notes section and
stored in the worktree-owned `worktree_notes` table (keyed by registry path).

- **Read-only by default.** Notes render as GitHub-flavoured Markdown
  (`NotesMarkdown.tsx`: react-markdown + remark-gfm, raw HTML ignored — never
  add rehype-raw to its default; GitHub comments get sanitized HTML through
  `GitHubCommentMarkdown`, see "Event details modal") until "Edit notes" swaps in the textarea; "Done editing",
  Esc, or collapsing the section flushes pending edits and returns to the
  rendered view. The "Show notes on home page" and cmux sync checkboxes show
  only while editing.
- **Placement follows the tab.** Wide, the Notes tab puts the card in the
  resource column above Follow resource, so the activity column gets the
  page's height; Git / Environment and cmux put it under the page header
  across the full width (Git / Environment then lays git state and the
  environment out side by side). The tab therefore lives in the page
  (`hooks/useDetailTab.ts`), not the card, and switching between the
  placements remounts the card. The tab is not remembered across worktrees:
  each worktree's page opens on Notes, or on Code when landing in the `?diff`
  drill-down. While cmux syncing is on it is remembered, in sessionStorage
  (`FOLLOW_CMUX_TAB_KEY`) because the page is remounted per worktree: cmux
  moving the page to another worktree is not the user asking for a different
  page, so the tab they were reading stays. Turning syncing off forgets the
  choice. It used to open on the **cmux** tab until one was picked, the page
  being the terminal's companion; syncing is how you move between worktrees,
  though, so that landed you on a tab you had not asked for on every switch.
  Notes either way now. Narrow has no side
  column: the card is always under the header. Clicking the worktree title to
  reset the page also returns the card to Notes.
- **Task checkboxes are clickable in the read-only view**, like a GitHub
  description. Each rendered task item knows its source offset (react-markdown
  `node.position`, passed to the checkbox via context); `lib/taskList.ts`
  `toggleTaskAt` flips exactly that `[ ]`/`[x]` marker, or returns null —
  leaving the text alone — if no marker is there. The edit saves at once
  through `useWorktreeNotes.editNotes`, which applies it to the latest draft.
- **Notes outlive the registration.** `registry.Unregister` does not touch
  `worktree_notes`, so a worktree recreated at the same path gets its notes
  back.
- **Own endpoint, not a field on `/api/worktree-info`**, so a git status
  refetch never overwrites notes being typed and a save costs no git
  subprocess.
- **Autosave** lives in `ui/src/hooks/useWorktreeNotes.ts`: the local draft
  is the truth while it has unsaved edits; server data is adopted on load and
  afterwards only while the draft is clean and the server's `updated_at` is
  newer than the last save (so a slow refetch cannot roll a save back). Every
  save writes its result into the TanStack cache — the card remounts on each
  visit, and would otherwise start from the first load's cached copy. Saves are debounced
  (`NOTES_SAVE_DEBOUNCE_MS`), at most one is in flight, and edits made during
  a save go out in a follow-up save. Pending edits are also sent when the
  section collapses, and on leaving. `beforeunload` sends them in a
  `keepalive` fetch even while a save is in flight (closing the tab may
  abort it), with that save's base as `base_notes`, and that save then sends
  no follow-up. An unmount (navigating within the app) aborts nothing: with
  no save in flight it sends the keepalive; mid-save it only puts the edits
  in the cache and lets the save's follow-up send them, based on what that
  save stored, so a same-line edit merges cleanly instead of conflicting. It
  keeps listening for `beforeunload` until that follow-up lands, and a failed
  save after unmount falls back to the keepalive. Browsers cap a keepalive
  body at 64 KiB, so past 60 KiB it omits `base_notes` and overwrites rather
  than fail. The
  card is keyed by path in `WorktreeDetailPage` so a draft never leaks to
  another worktree.
- **cmux description sync** (opt-in, per worktree, stored as `sync_cmux`; the
  checkbox reads "Sync with cmux workspace description") is two-way. The
  server matches the worktree's path to cmux workspaces with `cmux.Match` and
  syncs only when exactly ONE matches, addressing it by its UUID `id` (refs
  are index-based and shift; a cmux restart renumbers them, UUIDs survive).
  `worktree_notes` keeps the last text both sides agreed on (`cmux_base`) and
  the workspace UUID it was agreed with (`cmux_base_workspace`), plus a
  `version` that every write bumps. UI saves and the cmux pass write only if
  the version is the one they read (`UPDATE ... WHERE version = ?`), so they
  cannot overwrite each other; `worktree notes set` replaces the notes
  unconditionally by design, and its version bump makes the next pass push
  it. A matched workspace with no UUID is skipped. cmux reports
  no timestamp, so direction is decided by comparing each side to the base
  (`notes.Decide`, all texts `notes.Normalize`d: CRLF to LF, trailing
  whitespace stripped, ends trimmed, exactly what cmux does itself):

  | notes vs base | cmux vs base | action                    |
  |---------------|--------------|---------------------------|
  | same          | same         | nothing                   |
  | changed       | same         | push notes to cmux        |
  | same          | changed      | pull cmux into the notes  |
  | changed       | changed      | merge, write both         |

  No base, or a base recorded for a different workspace UUID, goes straight
  to the merge (an empty side takes the other). An empty description is never
  pulled: with notes present it is refilled from them, so clearing it in cmux
  does not wipe the notes; clearing the notes (UI or CLI) clears cmux.
  Unchecking sync stops syncing and clears the base, so re-checking is a
  first sync that keeps text that diverged meanwhile.
- **Merge** (`notes.Merge`) is a line-based three-way merge. Edits to
  different lines combine; a region both sides changed differently becomes a
  conflict block (`<<<<<<< notes` ... `=======` ... `>>>>>>> cmux`, or
  `other edit` when the other side is a concurrent notes write rather than
  cmux). With no base, the lines the two texts share stand in for it. With a
  real base, two pure insertions at the same spot are both kept with no
  markers (nothing existing was changed): lines both inserted appear once,
  and otherwise ours come first, so an insertion that extends the other
  collapses to the longer one. Shared leading and trailing lines are matched
  before the LCS tables are built, so large notes merge cheaply. The result is
  written to both sides and becomes the base, so a conflict is never re-merged
  into nested markers; resolving one is an ordinary edit.
- **Sync runs in two places.** Every notes save runs it at once, and the 5 s
  cmux pass (`cmux_unread.go`, the same listing as the unread-prefix step)
  runs it for each worktree with sync on, which also catches edits made while
  `worktree ui` was down and `worktree notes set` (the CLI only writes the
  DB). Editing a description in the cmux app emits no `cmux events`, hence
  the polling. A settled pass makes no extra cmux call. Under the
  per-worktree in-memory mutex (`notesLock`, never a DB lock; no transaction
  spans a cmux call), a pull or merge decided from the pass's earlier listing
  is re-decided against a fresh listing, so a save landing in between is not
  undone. Notes are committed BEFORE cmux is touched, so a cmux failure is
  reported in `cmux_sync`, never as a failed save. A pull or merge written
  into the notes records the incorporated cmux text as the base in the same
  write, so if the push that follows fails, the next pass retries the push
  rather than re-merging against an older base. The base otherwise advances
  only once both sides hold the same text. Version races retry up to three
  times (`notesSyncTries`); a save that loses all three gets 409.
- **Saves carry `base_notes`**, the server text the client's draft started
  from. If the stored notes have moved on (a pull, another tab, the CLI), the
  server merges the draft with them using `base_notes` as the base and returns
  the merged text, which the notes card adopts. Without `base_notes` (an old
  tab) a save overwrites. `notes` and `base_notes` are each capped at 64 KB
  (413 beyond that); the body limit is 8x that, since JSON escaping inflates
  text.
- **Live update.** The stream's 5 s tick compares a notes fingerprint
  (`notes.Fingerprint`) and sends `notes_changed` on `/api/stream`, catching
  writes from the cmux pass and other processes; the notes card refetches.
  With no unsaved edits `useWorktreeNotes` adopts the new text at once; with
  unsaved edits it saves them (with their `base_notes`) and adopts the merged
  result. Keystrokes typed during that save go out in the follow-up save.
- **Conflict markers render literally** (`ui/src/lib/conflictMarkers.ts`):
  in the read-only view each marker line of an in-order start / middle / end
  triple outside fenced code becomes inline code on its own paragraph, so
  `=======` is not a heading. The stored text, cmux and the editor keep plain
  markers. While markers are present, task checkboxes are inert.
- **Show on home page** (per worktree, stored as `show_on_home`, defaults ON
  — including for notes saved before the column existed): a checkbox beside
  the save status, visible in both modes, saved at once like the cmux one.
  `/api/worktrees` carries `notes` (one `notes.HomeNotes` query for the whole
  list) only when the setting is on and the notes are non-blank, and the home
  page's `WorktreeCard` renders them above its resources. There the card is
  one big link, so `NotesMarkdown` runs with `plainLinks` (no nested `<a>`)
  and task checkboxes stay inert. `show_on_home` is optional in the save
  request — absent keeps the stored value, so an older client's save cannot
  switch it off. Every save invalidates `["worktrees"]`.

### Unread (`internal/unread`, `internal/webui/unread.go`)

One read cursor per RESOURCE in `resource_read_cursor` (a worktree-owned
table), compared against `watcher_events.ts`. Unread is `ts > last_read_ts`,
strictly greater.

The CLI reads unread through the same code: `worktree unread` calls
`Server.AppUnread` (also the mac app's backstop) and `--by` calls
`Server.UnreadBy`; `worktree attention` and `worktree activity --unread` use
the same `unreadIndex` and `selfid.NotMineSQL`. `worktree resources mark-read`
moves the same `resource_read_cursor`, so marking read from the CLI clears it
in the UI for every worktree following the resource, and it skips Slack
threads, whose read state is Slack's.

**PR review comment events.** The poller tags `pr_review_comment` events
`comment:<id>` so the diff view's PR comments can show per-comment unread
dots under the PR's cursor; see "PR comments" under Code tab and diff view.

**The user's own events are never unread.** `internal/selfid` stores the
user's account ID per source in `self_identity` (GitHub `databaseId`, Jira
`accountId`, Slack user ID), resolved by `worktree ui` at startup and retried
every 10 minutes for any source that failed. Every unread query appends
`selfid.NotMineSQL`, which drops events whose `(source, author_id)` matches.
That covers `Summaries`/`Counts`, `SlackCounts` and the timeline's
unread-only clause. `unreadIndex.IsUnread` applies the same rule in Go with
`selfid.IsMine`. This is a query-time filter, and the cursor never moves on
its own: an event someone else wrote before the user's reply stays unread
until marked read, and `unread_through_ts` covers only others' events.
Events without an `author_id` (recorded before watcher v0.10.0, or
authorless, such as CI) always count. Requires watcher ≥ v0.10.0, which
added `watcher_events.author_id`.

**Single events marked read or unread.** `event_read` overrides the cursor for
individual events, keyed by the id the feeds carry (a watcher id, or `task:<id>`)
with a `state` of `read` or `unread`. With no mark an event is unread when past its
cursor; `read` means never; `unread` means always, even behind the cursor or with no
cursor row. Written by `Server.MarkEventRead` and `MarkEventUnread`, which
`POST /api/event-read`, `POST /api/event-unread`, the rows' Mark read, the details
modal and `worktree activity mark-read`/`mark-unread` all reach. The cursor does not
move, and a mark that would only repeat the cursor's verdict is deleted rather than
stored, so a later cursor rewind cannot leave one overriding it. Like the user's own
events, a mark is a query-time rule: `unread.NotMarkedReadSQL` and `MarkedUnreadSQL`
(`Summaries`, the unread-only clause), their `Task…` twins (`TaskSummaries`) and
`unread.EventUnread` (`IsUnread`, `taskFeedRow`, attention's `blocker_resolved`). The
notifier skips read-marked events but still adds them to its `seen` set, so taking a
mark back within the lookback window does not notify again; marking an old event
unread never notifies, since the notifier only looks at new rows.

A mark stores the event's `ts` too and only matches at that `ts`: the watcher
rewrites a commit's CI row in place, so a mark says nothing about the new result. Read
marks are never pruned, because undoing a Mark all read moves the cursor back behind
them. A write that changes nothing answers `changed: false`. The answer's `previous`
is the mark it replaced or deleted, which its undo puts back.

**Moving a cursor clears unread marks.** When the only unread event is an old marked
one, `unread_through_ts` is behind the cursor and the cursor cannot move, so
`unread.Mark` also deletes the resource's or task's unread marks at or before
`through_ts`, in the same transaction, and answers them as `cleared_unread`.
`unread.Restore` puts them back with the cursor, or not at all on a 409. "Did this
mark do anything?" is therefore not "did the cursor move": every client asks
`readChangeDidSomething` (`ui/src/lib/unread.ts`). A mark made after the page rendered
on an event at or before `through_ts` is cleared too, a small exception to Mark all
read clearing only what was shown.

Who can be marked: `TimelineEvent.can_mark_unread` is false for the user's own events,
running or out-of-date CI, out-of-date needs-rebase events, the bookkeeping events no
feed renders, Slack, and the user's own task events, and the server refuses those (400),
along with a resource no worktree follows, whose unread would have no card to clear it
from. The client checks that last case itself, through `isArchivedEvent`. Each refusal
has a reason code in `mark_unread_blocked` (the `blocked*` constants in
`internal/webui/unread.go`); the details modal shows Mark unread disabled, with a
tooltip per code (`markUnreadBlockedReason` in `ui/src/hooks/useMarkEventRead.tsx`,
which adds the archived case), and leaves it out when there is no code it knows. A new
code needs a tooltip there; `MarkUnreadBlocked` in `types.ts` makes that a type error. Slack events are refused either way, since Slack keeps one cursor per
thread, and rows offer no button on them. An unread Slack event's details modal does
offer Mark read (`useMarkSlackEventRead`), which writes to Slack itself: it fetches the
live thread (`/api/thread`) for Slack's cursor, then marks the thread read through the
message (`/api/thread/mark-read`, `external_ts`). If that also clears older unread
messages (after the cursor, not the user's own), the modal first warns how many and
waits for a confirm. The undo is `/api/thread/restore-read` with the fetched cursor,
as Mark all read's. The modal's blue outline is driven by `TimelineEvent.unread`. Mark unread is
only in the details modal and the CLI, since on hover it would sit on nearly every
row. On a touch screen (`(hover: none)`) a row shows neither Mark read nor ＋ Task, too
easy to press while scrolling; the details modal has both. An old event marked unread
stays where its `ts` puts it in the feed, so a badge can point at something further
down; Unreads only finds it.

**Bot description edits are unread only when marked.** An event with
`author_type = 'bot'` and type `jira_description_changed` or
`pr_description_changed` never reads as past the cursor
(`unread.NotBotDescriptionEditSQL` in the cursor branch of `Summaries`, `Counts`
and the timeline's unread-only clause; `IsBotDescriptionEdit` in `IsUnread`). The
rule is in the cursor branch only, so an explicit "Mark unread" still works, and
`ErrNeverUnread` does not refuse these events. They never notify, marked or not
(`notify_scan.go`).

**CI runs still in progress are never unread.** `ci_pending` ("CI running")
and `ci_workflows_pending` ("workflows running") are dropped the same way as
the user's own events: `unread.NotPendingCISQL` in `Summaries`/`Counts` and
the unread-only clause, `unread.IsPendingCI` in `IsUnread`. They still render
in the feeds. Only completions (passed, failed, failing) count, and they do
arrive as unread: the watcher rewrites the commit's CI bundle row in place,
`type` and `ts` both, so the completed run lands past the cursor.
Notifications already skip the same two types (`notifySkipTypes`).

**Out-of-date events are never unread either.** When a PR's head moves on, the
watcher sets `watcher_events.out_of_date` (and prefixes the title "[out of
date] ") on the superseded commit's CI bundles and needs-rebase event, and on a
head's needs-rebase event once its conflicts clear (watcher v0.26.0,
`MarkOutOfDate`). What they reported no longer holds, so they are dropped
exactly like running CI: `unread.NotOutOfDateSQL` in `Summaries` and the
unread-only clause, the `outOfDate` argument to `IsUnread`, and
`canMarkUnread` refuses them. Marking never moves `ts`, so it notifies nothing.

**Not the same model as agent-handler's.** Handler tracks unread per
*subscriber*, so each session has its own read state. This is per *resource*
and shared: marking a PR read in one worktree clears its dot in every worktree
tracking it.

**Slack threads have no cursor row — they read Slack's.** Slack owns a read
cursor for the current user and two systems must not both claim authority over
one thread, so every seeding path skips `slack` and the endpoint and CLI
command reject writes to it. The READ side, though, mirrors Slack's cursor:
the poller caches `last_read` beside `has_unread` in `watcher_resource_state`
(watcher `v0.8.1`), and `unread.SlackCursors` loads it into `unreadIndex`
alongside the worktree-owned ones.

**Two cursors, two clocks.** A Slack cursor is a Slack message ts and is
compared against `watcher_events.external_ts`; every other cursor is compared
against `ts`. That inverts this package's usual rule (`ts`, never
`external_ts`) on purpose — the timestamps live in different clocks and
Slack's cursor only means anything against Slack's own. The hazard that rule
prevents, read and unread interleaving under a divider, does not arise for
Slack: a thread's own feed is the rendered thread view, which draws its
divider from the live API, and the interleaved timelines mark events
individually. `slackTSGreater` parses both sides as floats rather than
comparing strings, because Slack ts values grow a digit
(`9999999999.x` sorts above `10000000000.x` lexically).

**Read-state writes refresh the cache before answering.** Every unread
surface except the thread view reads the poller-cached `has_unread` and
`last_read`, so a mark that only wrote to Slack left cards, dots, badges and
mark-all-read's Slack count stale until the next background poll reached the
thread. `/api/thread/mark-read`, `/api/thread/mark-unread` and
`/api/thread/reply` therefore call `refreshSlackThread` after Slack accepts
the write: if a worktree tracks the thread, it is re-polled synchronously via
`pollOne`, and the client invalidates `worktrees`/`resources`/`timeline` when
the response lands. Untracked threads have no cache and are skipped.

**The dot vs. the divider.** `has_unread` answers "does this thread have
anything new?" and drives the resource dot; `last_read` answers "which
messages are new?" and drives `TimelineEvent.unread` on individual replies.
Writes still go to Slack, via the thread view's "Mark thread read".

**Slack threads carry `unread_count` too.** `unread.SlackCounts` counts a
thread's events newer than Slack's `last_read` — the same events the
timelines mark unread, via the shared `unread.SlackNewerSQL` predicate (also
used by the global timeline's unread-only filter). `unreadIndex.fill` then
ties the count to `has_unread`, Slack's own verdict: 0 when Slack says read,
whatever stale events say, and at least 1 when Slack says unread, since an
unread message the poller never recorded as an event (an unread root, say)
still counts. So a thread's number and its dot always agree, and Slack
threads count in the card badges, the worktree totals and the tab title like
everything else. `fill` is the one place any endpoint sets `unread_count`.

**Seeding.** A resource with no cursor row reads as zero unread, so rows must
actually get written or a resource would never earn its first dot:
`resources.Add` seeds new subscriptions, and `internal/db`'s migration
backfills existing ones at their newest event. Both are INSERT OR IGNORE, so a
second worktree subscribing to a resource someone already reads inherits that
cursor rather than resetting it.

**Tasks have cursors too, in the same table.** A task's cursor is a
`resource_read_cursor` row with `resource_type` `task` and the task id as
`resource_id`, so `unread.Mark`/`Restore` serve it unchanged. A task event is
unread when its actor is not the user (`agent` or `system`) and `ts > cursor`; unlike a resource, a MISSING
row reads as `''`, so every non-user event counts until the task is first marked
read. The user's own events never count, and a deleted task's never appear.
The actor rule has ONE source, `internal/tasks/unread.go`: the unread-actors
list (`agent` and `system`), `tasks.CountsAsUnread(actor)` for
Go and `tasks.UnreadActorSQL(col)` for SQL. `unread.TaskSummaries`, the
feeds' `unread` flag (`taskFeedRow`), their `unread_only` filter
(`FeedQuery.UnreadActorsOnly`) and the notifier (`readNewTaskEvents`) all go
through it; none spells `'agent'` itself.
`unread.TaskSummaries` returns `{Count, NewestTS}` per task in one query.
Written by `POST /api/task-read` (404 for a missing or deleted task) and
undone by `/api/task-read/restore` (the same CAS 409 as resources).
`GET /api/task-unread` lists a scope's tasks with unread events (feed
membership: completed and archived included), newest first, for mark-all-read.

Same-second events can be marked read unseen. `ts` has one-second
resolution and the cursor compares `ts > cursor`, so marking read through an
event's `ts` also reads any other event stamped in that same second, even one
that landed after the page was rendered. Resources share this (their `ts`
is the same RFC3339 second clock); it is accepted as the cost of a plain-ts
cursor.

A Slack thread's card counts its linking tasks' unread
(`task_unread_count`), which the thread view itself cannot show. The thread
view's Mark read (`ThreadView`'s `handleMarkRead`, `taskUnreadCount` prop)
also marks those tasks: it fetches `GET /api/task-unread?scope=resource&type=slack&id=<id>`
and marks each through its `newest_ts`, after the unchanged Slack mark; it
is enabled while either is unread, and its one undo restores both.

**How task unread counts in the badges.** `unreadIndex` loads the task
summaries and `tasks.BuildScopeIndex` (every worktree's and resource's task
ids, from ONE tasks load) lazily, on the first task question, so
`/api/worktrees` pays for membership once however many worktrees it lists.
The worktree and resource lists already load tasks for `open_task_count`,
so they use `tasks.CountsAndScope` and prime the index with its membership
(`openTaskCountsPriming`): one compute serves both. The timeline enricher's
resource chips use `fillOwn`, which skips the task part, so timelines never
load task unread (`TestTimelinesDoNotLoadTaskUnread`).
- A resource's `unread_count` adds its linking tasks' unread
  (`task_unread_count`, reported separately too). `unread_through_ts` stays
  the resource's own: task events clear through the task's cursor. For a
  Slack thread `has_unread` stays Slack's verdict and `resourceHasUnread`
  ORs in `task_unread_count`.
- A worktree's `unread_count` is its resources' own unread (each
  `unread_count − task_unread_count`) plus `worktreeTaskUnread`: the sum over
  the DISTINCT tasks in its scope, so a task linking two of its resources
  counts once. That is exact because every task event belongs to exactly one
  task. `has_unread` turns on while that is above 0, and the cmux mailbox
  (`worktreeHasUnread`) asks the same question. It runs every 5s, so it
  checks the resources' own unread (`fillOwn`) FIRST and loads task unread
  (`worktreeTaskUnread`) only when none is; a task linking one of the
  worktree's resources is in its scope, so nothing is lost
  (`TestCmuxMailboxChecksResourceUnreadFirst`).
- `taskDTO.unread_count` is the task's own count, and `unread_through_ts`
  (absent at 0) the newest of those events, from the same summary.
- `taskDTO.combined_unread_count` (always sent) is `unread_count` plus the
  OWN unread (`unread_count − task_unread_count` after `fill`) of each
  distinct resource link a live worktree follows: what the task's Activity
  tab, Everything view, holds unread. Own, so a PR two tasks link never
  counts one task's events in the other's total. A link only a task's
  `task:<id>` hold subscribes, or no one, adds 0: what isn't followed isn't
  unread. Individually linked events (`event_links`) are not added. Each
  linked resource is counted on its own, so a watcher event tied to two of
  the task's linked resources counts once per resource.
  `task_linked_unread.go`: `followedResources` reads the followed set in one
  query (`subscriber LIKE 'worktree:%' AND deleted_at IS NULL`, the set
  `unread.IsFollowed` checks per event), and `taskUnreadReader` holds one
  `unreadIndex`, that set and a per-resource DTO memo for the request, so
  `GET /api/tasks` and each single-task answer (create, update, state,
  detail) read them once, however many tasks they fill.

**`unreadIndex` is request-scoped**, for the same reason `eventEnricher` is:
cursors move from other processes (`worktree resources mark-read`,
agent-handler's shell-outs) writing this same SQLite file, which this server
cannot observe. Build one per request; never hang it off `Server`.

**`worktreeSummary.has_unread`** aggregates the question across ALL of a
worktree's resources, related ones included, and drives the card's left-border
accent. Deliberately server-side: related resources are counted in the
response but never listed, so a client folding over `focus_resources` alone
would miss their unreads.

**The tab itself is an unread surface** (`ui/src/hooks/useUnreadFavicon.ts`).
Mounted once beside `useSSE` in `App.tsx`, it folds the worktree list through
`lib/unreadBadge.ts` and, while anything is unread, blinks the favicon between
`/favicon.svg?v=2` and `/favicon-unread.svg` (the same tile with a blue dot)
and badges the title — `Worktree (3 unread)`, or `Worktree (unread)` when the
unread has no countable tally behind it (only an older cached response now —
Slack threads count at least 1 while unread). Spelled out rather than a bare
`(3)` because the macOS window takes its title from this too, where it reads
as a sentence in the Window menu and the window switcher. It has no
polling of its own: the `["worktrees"]` query the pages already use is
invalidated by the stream, so the tab starts on the event and stops on the
mark-read. A GLOBAL task's unread (a task in no worktree's scope) is not in
the badge or the favicon: they sum the worktree list, and such a task belongs
to no worktree. It shows on the task's row and in the home feed instead (see
the Phase 4 decisions log).

The blink ticks from a Worker (`lib/blinkTicker.ts` + `blinkWorker.ts`), not
`setInterval`. Chrome throttles a chained page timer to roughly once a minute
once a tab has been hidden for five minutes — precisely the tab this feature
exists for. Worker timers are exempt. The `setInterval` fallback is for
anywhere a module Worker cannot be constructed, jsdom included, which is what
the tests exercise. The blink deliberately does NOT check
`document.hidden`: it is meant to be caught peripherally, on the focused tab
as well.

**`through_ts` is client-supplied.** The endpoint never substitutes a
server-side `MAX(ts)` — events arriving between render and click must stay
unread rather than being swallowed by a button that promised to clear a
specific number. The cursor only moves forward, so a stale replay is a no-op.

**Mark all read** (`ui/src/components/MarkAllReadButton.tsx`, on the worktree
page's unified Activity header and the home page's Activity controls, over
`/api/all-resources`) keeps that promise across resources. It is hidden while
a search, source toggle, event-type filter, Humans only or My activity only
narrows the feed:
cursors are per resource, so it can only clear everything, and beside a
narrowed feed it would clear what is not shown. Unreads only and Include
archived do not hide it.
Beside the checkboxes, the modal previews what will be cleared: the page's
own feed (global, never archived; or the worktree's), unread only, narrowed
to the checked types. A preview row behaves as in the page's feed; one that
navigates closes the modal first. Its
modal lists one checkbox per resource type with unreads, all checked by
default — "Mark 3 GitHub events in 2 PRs as read", "… Jira events in … issues",
"… Slack messages in … threads" — and marks only the checked types. GitHub/Jira
resources each post `/api/resource-read` with their `unread_through_ts`,
which comes from `unread.Summaries`, the same query as `unread_count`, so it
is the newest of exactly the events counted, never "now". Slack threads post
`/api/thread/mark-read` — a write to Slack itself — through their cached
`updated_ts`, the latest message as of the poll that flagged them.

Every form also clears the unread **tasks** of its feed (`taskScope`: `all`
on the home page, the worktree on its page, the resource in the single form),
listed by `GET /api/task-unread` (query key `["tasks", "unread", scope]`, so
the stream's task invalidations keep it live) and each posted to
`/api/task-read` through its `newest_ts`. The multi-resource modal lists them
as rows below the types ("T7 title", the ref in `--task-accent`), each
checked by default and remembered as an exclusion like the types; the preview
adds the `task` type while any is checked and drops an unchecked task's rows
client-side. A resource's line counts only its OWN unread
(`unread_count − task_unread_count`): its tasks clear through their own
cursors. So a Slack thread whose only unread is task activity (`has_unread`
false) is not marked in Slack at all; its tasks are. The button shows while
either kind has anything unread.

The task modal's header has its own **Mark all read**, the same
`MarkAllReadButton`, always mounted and rendering nothing while nothing is
markable (so a refetch never unmounts an open confirm). Its
`resources` are `TaskDetail.linked_resources` (the task's resource links,
unread fields filled for followed ones, zeroed for the rest so they are no
targets), its `taskScope` is `{ kind: "task", id }` and its `feed` is
`{ task: id, showResource: true }`. So its rows are the linked resources by
source plus the task's own unread as one task row — exactly the set
`combined_unread_count` counts, so the count and the clear agree. A linked
resource's cursor is shared by every worktree following it, so it moves only
through a checkbox in this modal, never silently. The preview (`feed.task`)
reads the task's activity (`useTaskActivity(id, { filter: "all" })`, the
Activity tab's Everything view), which has no unread-only filter, and narrows
it client-side to unread rows whose source is checked: a watcher row only
when its resource (`type:id`) is a checked target, a task row only when its
task is checked. Since that narrowing is per page, it offers Load more while
the feed has more, even when a page held no unread row. Opening the task
marks nothing.

Every mark-read path refreshes `["tasks"]` as well as the worktrees,
resources and timelines, because a linking task's `combined_unread_count`
includes the resource: Mark all read, the per-event marks
(`useMarkEventRead`), the Slack details mark (`useMarkSlackEventRead`) and
the Slack thread view's read, unread and send (`ThreadView`'s
`refreshUnreadSurfaces`).

**Undo** (`ui/src/components/UndoToast.tsx`, `@mantine/notifications`). Every
mark-read made from the UI — Mark all read, in any form (the task modal's
included), and the Slack thread view's Mark read — shows a toast for 10 seconds with an Undo button
(also Z; U is taken by Show unread only) that puts the cursors back. Z works
with a modal open too: the toast lives in the notifications portal, outside
any modal, so it passes `aboveOverlays` to `useButtonHotkey`, which otherwise
ignores a button outside a dialog while an overlay is open. Only the newest
undo toast on screen answers Z and shows its hint (read from Mantine's
`notificationsStore`), so one press never undoes several things; older
toasts keep their Undo buttons. The toast ends at a
fixed deadline (`UNDO_WINDOW_MS`, a `setTimeout` that hides it, cleared by
the toast's `onClose` when it closes first): hovering does not extend it,
unlike Mantine's own `autoClose`. A task's state change, subtask check and
delete show the same toast (see "Undo for tasks"):

- GitHub/Jira: `/api/resource-read` answers `{previous_ts, last_read_ts}`
  (`unread.Mark`, read and write in one transaction), and the undo posts it
  back to `/api/resource-read/restore` (`unread.Restore`). That is the ONLY
  path that moves a cursor backward, and it is a compare-and-swap: it applies
  only while the cursor still reads `last_read_ts`. A later read — another
  tab, the CLI, agent-handler — gets 409 rather than being rewound past. A
  null `previous_ts` deletes the row again. A mark that moved nothing
  (`previous_ts == last_read_ts`) is not offered for undo.
- Slack: Slack has no "set last_read", only mark-unread from a message,
  which sets last_read to just before it. `/api/thread/restore-read`
  `{channel, thread_ts, last_read, through}` fetches the thread, finds the
  first message after `last_read` (`""` = never read = the root) and marks
  unread from there, then re-polls like the other thread writes. The fetch
  happens at undo time, not mark time, to keep it off every mark. 409 when
  Slack's live cursor is past `through` (read further since, possibly in
  Slack itself). The old `last_read` comes from the thread view's live
  `lastRead`, or for Mark all read from the resource's cached `last_read`
  (now on `resourceDTO`).

- Tasks: `/api/task-read` and `/api/task-read/restore`, exactly as
  GitHub/Jira, over the task's cursor.
- A single event, read or unread: `/api/event-read/restore` puts back the mark the
  write replaced (`previous`, none when empty), only at the `ts` it was made, so
  there is no conflict to report. An undone Mark all read leaves read marks in place
  and restores the unread marks it cleared.

**Undo for tasks.** A state change, a subtask check or uncheck, and a delete
answer with `undo_event_id` (omitted when nothing changed, so there is
nothing to offer), the id of the event the write recorded. `POST
/api/tasks/undo {event_id}` takes only that id: `tasks.Undo` dispatches on the
event's type and restores everything from the stored event, including a
completion's or delete's blocker cascade. It is a compare-and-swap like
`/api/resource-read/restore`: 409 unless the event is still the task's newest
of its kind and the value is still the one it set. An undo deletes the event
and its cascade events rather than writing a "reverted" one, so history shows
nothing and a restored blocker never sends a second "Unblocked" notification.
It runs `afterTaskWrite()` afterwards, like the writes it reverses. The CLI is
`worktree tasks undo <event-id>`; its `state`, `delete` and `subtask
check`/`uncheck` `--json` carry the same `undo_event_id`. A failed `tasks
undo` prints just its error, once, with no usage block, and exits 2
(`SilenceUsage`/`SilenceErrors` on that command only).

Details, as built (`internal/tasks/undo.go`, `purge.go`):

- **The token is the event id.** Nothing else identifies the change; the
  server re-derives the task, the restored values and the cascade from the
  stored `task_events` row. `state` payloads carry `prev_started_at` /
  `prev_completed_at`; subtask payloads carry `{subtask_id, text, from, to}`.
- **CAS and 409.** State change: the event is the task's newest
  `task_state_changed` and the state still equals its `to`. Subtask: the
  newest check/uncheck event for that subtask and the box still equals `to`.
  Delete: `deleted_at` equals the event's `ts`. Anything else, including an
  agent change in between, is `ErrUndoConflict` -> 409 and changes nothing
  (no version bump). Only the newest change is undoable. A state change or
  subtask check whose task has since been deleted, or whose subtask has
  since been removed, is a 409 too: the event was issued and the thing
  changed since.
- **Who may undo.** The user may undo any undoable event. An agent (the CLI
  under Claude Code or a handler session, or `--as-agent`) may undo only an
  event whose actor is `agent`; anything else is `ErrUndoForbidden` ("only
  the user can undo the user's changes") -> 409 on the web and exit 2 in the
  CLI. An undo writes no event, so this is what keeps an agent from changing
  the user's work invisibly. The web always acts as the user.
- **Missing event.** `task_events` is AUTOINCREMENT, so a missing id at or
  below `sqlite_sequence.seq` was issued once and has since been undone or
  purged: conflict (409). An id never issued is `ErrNotFound` (404), and that
  is the only 404. A wrong
  event type, another task's event, the system actor or a pre-undo event
  without `prev_*` is `ErrInvalid` (400).
- **Cascades are in the transaction, both ways.** `SetState` and `Delete`
  call `settleTaskBlockersTx` in their own transaction: every resolver-owned
  task blocker naming the task (as blocking or blocked task) is resolved or
  unresolved as `system`, and the entries are stored in the event payload's
  `cascade`. Each resolve stores the id of its event as
  `task_blockers.resolved_event_id`. Undo reverses a resolve only `WHERE
  resolved_event_id = <that event>` (exact match, so a later resolution is
  left alone), and an unresolve only while the blocker is still unresolved,
  restoring the earlier resolution field for field. `AddBlocker` also settles
  an already-satisfied task blocker in its own transaction.
- **Undo settles too.** After putting the task back, an undo calls
  `settleTaskBlockersTx` for it in the same transaction, marked `on_undo`:
  a resolution it writes carries `"on_undo": true`, which the Unblocked
  notifier skips like `on_add` (the user's own undo is not news), and an
  unresolve of a blocker whose resolution was itself an earlier undo's
  `on_undo` one deletes that event and clears the row instead of writing an
  unresolve. So X blocked by W, delete X, delete W, undo X's delete, undo W's
  delete leaves X's history exactly as before, with no "Unblocked" at any
  point. The after-commit resolver stays as a safety net for drift (it finds
  nothing after these writes) and runs after every undo.
- **Undo deletes history.** The undone event and its cascade events are
  deleted, even for a cascade blocker that changed since (otherwise the
  notifier could still send "Unblocked" for a completion that was undone). No
  "reverted" event is written. The task's `updated_at` becomes now.
- **Purge.** `tasks.PurgeDeleted` runs from `StartPolling` at start and every
  5 minutes (`taskPurgeInterval`) and removes tasks deleted more than 1 hour
  ago (`taskPurgeAfter`): the task, its events, read cursor and `task:<id>`
  subscriptions, with subtasks, links and its own blockers cascading. Other
  tasks' blockers on a purged task stay (`blocking_task_id` has no FK) and
  label as "T<id> (deleted)" (a soft-deleted, not yet purged, one keeps its
  "T<id> <title>" with status "deleted"; if reading the blocking tasks fails,
  the label is a neutral "T<id>" with no status). An undo of a purged task's
  event is a 409, since its events are purged with it.
  A no-op sweep bumps nothing.
- **API shape.** `/api/tasks/delete` answers 200 `{undo_event_id}` (it was
  204). Delete in the UI asks first (an inline "Delete? Yes / No"), then
  offers an Undo toast; undoing it reopens the modal.

A partial failure in Mark all read still offers to undo the writes that
landed. Its undo (`undoAll`) runs every restore to the end even when one is
refused, so a 409 on one cursor still restores the rest, and reports every
failure in one "Couldn't undo" toast, each named by its item when the undo
covered more than one ("T12: …; #4521: …").

A selected PR/Jira resource's Activity tab carries the same button at the
right end of its tab bar, in its `single` form: one resource, so no
checkboxes — the modal is just the preview of that resource's unread events
(the worktree feed narrowed to it, unread only), and confirming marks it
through its `unread_through_ts` like any other. Hidden while a search narrows
that feed, and on the Linked tab.

**Show unread only** (`UnreadOnlyToggle`) is one UI-wide choice
(`useUnreadOnly`): persisted in localStorage under `worktree.unreadOnly`, shared
by every toggle in the tab via `useSyncExternalStore`, and carried to other
tabs by the `storage` event. The home page's toggle sits beside the worktree
sort control; the worktree page's beside Follow resource. When on it hides
worktrees without `has_unread` and resources without `hasUnread` (empty states
"No worktrees with unread events" / "No resources with unread events"), and
narrows the two unified feeds to unread events. A selection that arrives
hidden by the filter (never listed) turns "Unreads only" and the source filters
off so it shows; one that was listed and then drops out — typically one just
marked read — is deselected by the stale-selection effect, with `replace`. The single-resource feed is never
narrowed: one cursor keeps its unread events together at the top under the
divider. Reordering a filtered resource list saves the FULL order
(`mergeVisibleOrder`), because the server appends any card an order omits to
the end of its group, which would sink every hidden card. The feeds filter SERVER-side via `unread_only`, since the
feeds page with a limit. The worktree timeline filters in memory on
`te.Unread`, IsUnread's own verdict. The global timeline pages in SQL, so
`unreadOnlyClause` re-implements IsUnread as a predicate — both clocks,
Slack compared numerically — and
`TestGlobalTimelineUnreadOnlyMatchesIsUnread` pins the two together. Change
either and you must change the other.

### SSE (`/api/stream`)

On connect, flushes headers and sends one heartbeat at once. Every 5s, checks
`MAX(ts)` on `watcher_events`; if it advanced since the last tick (or since
connect), emits `event: events_new\ndata: {}\n\n`, then always emits `event:
heartbeat`. The heartbeat's data (`heartbeatMsg`) is
`{"kubeconfig_checked_at","listeners_checked_at"?}` (RFC 3339): when the
server last checked the kubeconfigs (every tick) and last scanned ports
(omitted while scanning is off, before the first scan, and on a
`listeners=0` stream). `useSSE` puts them in `lib/checksStore.ts` for the
Network and Kubeconfig sections' "· checked … ago" (`CheckedAgo`), shown only once a check is over a minute old (updates have stopped). The frontend treats `events_new` purely as a
cache-invalidation signal (no payload). In the same tick it compares
`tasks.Version` with the value seen at connect (or last tick) and emits
`event: tasks_changed\ndata: {}\n\n` when it advanced; see "Tasks". Likewise it
compares `notes.Fingerprint` (`COUNT(*)` and `SUM(version)` over
`worktree_notes`, so every `Set`/`CompareAndSet` moves it and `SetBase` does
not) and emits `event: notes_changed\ndata: {}\n\n`, which `useSSE` answers by
invalidating `["worktree-notes"]` and `["worktrees"]`
(`seedNotesFingerprint` / `notesFingerprintChanged`; a read error reports no
change).

Background jobs ride the same stream (`stream.go`, "Background jobs"). The
handler subscribes to the job manager before it sends the first heartbeat and
the snapshot (after the stream's other registrations), then sends
one `event: jobs` with `{"jobs":[…]}` (every visible job, never null) right
after the first heartbeat, and one `event: job` per later change, whose data
is the job itself; a dismissed job arrives once more with `dismissed: true`.
`useSSE` replaces the whole list from `jobs` and upserts from `job`
(`lib/jobsStore.ts`). Its `isJob` guard checks the strings and every step, and
accepts **any** `kind` string: a kind this build has no name for still has a
toast, and rejecting it would make a newer server's jobs vanish from an older
tab. One unreadable job in a snapshot is dropped on its own rather than with
the list, which would hide every other job too. A finished job also invalidates
`["worktrees"]`, `["cmux"]`, `["tasks"]`, `["resources"]` and `["timeline"]`,
since a delete takes the worktree's resources, its timeline entries and its
tasks' link to it as well. If the manager drops the stream
for falling behind, the handler returns and the tab's reconnect fetches a new
snapshot, so no tab can stay on a state it cannot trust.

A stream opened with `?tab=<id>&route=<path>&visible=1|0` also registers that
tab for browser notifications, and may carry `event: notification` messages
addressed to it; see "Notifications" below.

Every stream also carries `event: cmux_focus` (`{"workspace_id","path"}`)
whenever cmux focuses a different workspace; see "Follow cmux" under
"cmux integration".

Every stream also carries `event: kubeconfig_changed` (`{}`) when any
worktree's kubeconfig file changed; see "Kubeconfig section".

Every stream also carries `event: listeners_changed` with the whole
listening-ports snapshot as its data (`{"enabled","ports","ranges"}`; see
"Listening ports" below): once on connect when the server has a snapshot,
then whenever a scan's result changes. A stream opened with `?listeners=0`
opts out — it gets no `listeners_changed` and does not keep the scanner
running. The mini view uses it, since its stream stays open for good.

### Listening ports (`listeners.go`, `internal/listeners`)

Which TCP ports each registered worktree's processes listen on. Live
process state, held in memory only, never in the DB.

- **Scanning.** `internal/listeners.Scan` lists listeners with batched
  `lsof` calls (about three spawns per scan) and attributes each to the
  worktree containing its process's cwd, else its nearest ancestor's; the
  deepest worktree wins. `Server.scanListeners` feeds it every registered
  worktree with its reserved range (`ports.Lookup(conn,
  filepath.Base(path))`), canonicalized with `listeners.Canonical`.
- **Only while someone is looking.** `listenersHub` (mirrors
  `cmuxFocusHub`) owns the scan loop: the first subscriber — a
  `/api/stream` without `listeners=0` — starts it, the last to unsubscribe
  cancels it. It scans at once on start, then every 10s
  (`listenersInterval`) or on `kick()`. A new loop waits for the previous
  one to exit, and a cancelled loop publishes nothing, so a tab reopening
  while a scan is in flight never runs two scans at once or publishes a
  stale result.
- **Publishing.** The hub keeps the last published JSON and publishes only
  when a scan's JSON differs (map keys marshal sorted, so equal snapshots
  compare equal). New subscribers get the last snapshot immediately, which
  is what makes a reshown hidden tab correct without a refetch. Sends are
  buffered and non-blocking. A failed scan is logged via `s.logger()` and
  keeps the last snapshot.
- **Payload.** `{"enabled":true,"ports":{"<worktree path>":[{"port",
  "addresses","pid","process","in_range"}]},"ranges":{"<path>":"4090-4099"}}`.
  Worktrees with nothing listening are absent from `ports`; `ranges` has
  every worktree with an allocation. A worktree without one has no range to
  violate, so its ports are all `in_range: true`.
- **Disabled.** While `portScanDisabled` (`SetPortScanDisabled`, the
  Settings toggle) is set, the loop does not scan and publishes exactly
  `{"enabled":false,"ports":{},"ranges":{}}` (once, through the same change
  check); turning it back on should `kick()` for an immediate scan.
- **Tests** never spawn `lsof`: `listenersScan` is a `Server` seam, and
  `testServer` stubs it with an empty enabled snapshot.

**Hidden tabs over plain HTTP close their streams** — this one and a Slack
thread's `/api/thread-events` (`lib/backgroundStreams.ts`). The loopback
listener is HTTP/1.1, where the browser allows six connections per host, and
an open stream holds one indefinitely: with enough cmux browser panes on the
UI (each one a tab, almost all hidden), streams took every connection and
other tabs' page loads and fetches queued in the browser forever, which
looked like a hung server. So on `http:` a tab closes its streams on
`visibilitychange` to hidden, opens none if it loads hidden, and on reshow
reopens them after invalidating what it may have missed (`useSSE`: timeline,
worktrees, resources, cmux; `useThread`: refetches the thread in place, since
`/api/thread-events` sends nothing on connect). cmux does report panes that
aren't on screen as `hidden`. The cost: a hidden HTTP tab is not in the tab
registry, so it gets no browser notifications and its unread favicon doesn't
update. HTTPS (`ui.https_port`) is HTTP/2, which multiplexes everything on
one connection, so tabs there keep their streams while hidden.

### Kubeconfig section (`internal/kubeconfig`, `kubeconfig.go`, `KubeconfigPanel`)

The Environment tab's right column shows, below Network, the current
context of the file the worktree's `KUBECONFIG` names: cluster API server
URL, user, and namespace when the context sets one. `kubeconfig.Read`
decodes only those fields (never tokens or certificates, which never leave
the server) and reports `state`: `ok`, `missing` (no file), or
`no_context` (unparseable, empty `current-context`, or a name no context
has). A cluster or user the context names but the file doesn't define is
omitted, and the panel says "not found". `oc login` names user entries
`<user>/<cluster>`; the cluster suffix is trimmed for display.

It rides `/api/worktree-info` as the `kubeconfig` field: no endpoint of its
own, and **no cluster is ever contacted** — it shows what you're
configured for, not whether the token still works.

Live updates: every stream's 5s tick stats each registered worktree's
kubeconfig (`kubeconfigFingerprint`: path, mtime, size; no reads, no
processes) and sends `event: kubeconfig_changed` (no payload) when it
changed; `useSSE` invalidates `["worktree-info"]`. The fingerprint is
taken before the stream's headers are flushed, so a change made the moment
a client connects is still seen. This is independent of the port scanner
and its Settings switch: turning port scanning off doesn't stop it.

## Tasks

`internal/webui/tasks_api.go` is a thin JSON layer over `internal/tasks`
(the routes are in the HTTP API table above). Every web write is
`tasks.Actor{Kind: tasks.ActorUser}`. Tasks contact no external service, so
the watcher toggles do not apply.

- **Wire shape.** `taskDTO` mirrors the CLI's JSON (`cmd/tasks_json.go`) but
  with a numeric `id` plus its display `ref` (`"T42"`), the `rank`, and
  `subtasks_total`/`subtasks_done` instead of the subtasks. `links` and
  `implicit_worktrees` are always `[]`, never null. Link `focus` is the
  library's `Primary`. A link's `worktrees` (never null) is, for a resource
  link, the canonical paths of the worktrees actively following it
  (`worktree:` subscribers only, so a task's `task:<id>` hold never counts),
  sorted; `[]` for a worktree link and an archived resource. It comes from
  `tasks.Link.FollowingWorktrees`, filled in `compute` from the
  subscriptions it already loads for `Implicit`, not a per-link query.
- **Errors.** `tasks.ErrInvalid` → 400, `tasks.ErrNotFound` (including
  `ErrLinkNotFound`) → 404, else 500. Bodies are capped at 64 KiB.
- **The server only scopes.** `GET /api/tasks` returns the scope's tasks in
  master order; sorting (priority, due, recently updated) and filtering
  (priority, starred, search) happen client-side.
- **Open-task counts.** `worktreeSummary.open_task_count` and
  `resourceDTO.open_task_count` (so also `allResourceDTO` and the worktree
  list's focus resources) come from ONE `tasks.OpenCounts` per request. A
  worktree's count is looked up by its canonical path
  (`wdb.WorktreePathFromSubscriber(wdb.Subscriber(path))`, see the subscriber
  gotcha); a resource's by `"type:id"`. If `OpenCounts` fails, the listing is
  still served, with counts of 0, and the error is logged.
- **Live updates are version-driven.** `tasks.Version` is a counter every
  committed tasks write bumps (CLI and agents included, since they share the
  DB). `/api/stream` seeds it on connect and emits `tasks_changed` on the 5s
  tick when it has advanced (`seedTasksVersion` / `tasksVersionAdvanced`,
  unit-tested directly because the ticker has no seam). The client treats it
  as an invalidation signal for its task queries and counts.

### Task detail API (`tasks_detail_api.go`, `task_timeline.go`)

- **`taskDetailDTO`** is `taskDTO` plus `detail_links` (same order as
  `links`, each with a display `title` — custom name, else cached title,
  else short ref like `#123`; a worktree's branch, else basename — and the
  resource `url`, found from any subscription, else any event, else derived
  for PRs and links), `implicit` (each implicit worktree with its branch and
  `via`, the `"type:id"` resource links it follows), `subtasks`,
  `event_links`, and `linked_resources` (never null): the task's resource
  links, in link order, as `resourceDTO`s carrying the unread fields
  `MarkAllReadButton` needs (`unread_count` with `task_unread_count` inside
  it, as on a resource card, `unread_through_ts`, and Slack's `has_unread`,
  `updated_ts`, `last_read`; `primary` is the link's focus flag). A link no
  worktree follows is listed with its unread fields cleared. See "Unread"
  for `combined_unread_count`. Every write route answers with the fresh
  detail.
- **Work log** (`tasks_worklog_api.go`). `POST /api/tasks/worklog/add`
  `{id, text}`, `.../edit` `{event_id, text}` and `.../delete`
  `{event_id}` write `task_work_logged` events (`tasks.LogWork`,
  `EditWorkLog`, `DeleteWorkLog`) as `webActor`, run `s.afterTaskWrite()`
  and answer with the task detail. Only a work log entry is editable or
  deletable: any other event id is a 400 (`tasks.ErrNotWorkLog` wraps
  `ErrInvalid`), an unknown one a 404. Text is trimmed, non-empty, at most
  4000 runes. The feed row is titled `Worked on “<task title>”`, labelled
  "work logged", with `body` = the entry text and `edited_at` (omitted
  until edited) from the payload. Every feed renders task events through
  `taskEventToTimeline`, so `edited_at` is on a work log row in the global
  and worktree timelines too, not only the task's Activity tab. Editing or
  deleting a work log of a soft-deleted task is a 404 before anything is
  written (`loadWorkLog` requires a live task).
- **Blockers** (`tasks_blockers_api.go`). `taskDTO` carries `blocked`,
  `blocker_count` (unresolved) and `open_blockers` (the unresolved
  blockers, oldest first, as `{label, resource_type?, resource_id?}` — the
  resource only on a resource blocker, so the row's "blocked" chip can
  preview it as the Resources tab shows it; never null; false, 0 and [] for a done
  task, which is never blocked; `GET /api/tasks` builds them
  from one `tasks.UnresolvedBlockers` per request). The detail adds
  `blockers` (unresolved first: `{id, kind, label, url?, status_label,
  resolved, resolved_auto, resolved_reason, manual_resolvable, task_id?,
  resource_type?, resource_id?, text?}`) and `blocks` (`[{id, ref, title,
  state}]`, the tasks this one blocks, in master order); both never null.
  A label is "T<id> <title>" for a task (deleted ones too, via
  `tasks.Heads`), the same display title as `detail_links` for a resource
  (`resourceDisplayTitle`), the text for other. `status_label` is a task's
  state ("deleted" once gone), a PR's merged/closed/open from the cached
  state, a Jira issue's cached status name (`jiraBlockerStatus`, else the
  resource card's status), and "resolved" or "" for Slack, link and other.
  All of it reads only the DB, never the network.
  `manual_resolvable` is `tasks.ManuallyResolvable`: other, Slack, link.
  Every blocker write runs `s.afterTaskWrite()` before answering (an add
  runs `s.afterBlockerAdd(id)`, which marks the new blocker's resolution
  `on_add`). A resource added by `url` keeps it (`url` in the DTO, and on
  its hold).
  `resourceDTO.blocks_count` comes from ONE `tasks.ResourceBlockCounts` per
  request in `/api/worktree-resources` and `/api/all-resources`. Blocker
  events are titled "Blocked by …", "Removed blocker …", "Unblocked: #4498
  merged" (automatic) / "Resolved blocker …" (by hand) and "Blocked again
  by …", with a resource's `type:id` label shortened to its short ref;
  `system` events are authored "worktree".
- **Event-link snapshots.** A linked event is stored as a key (`ev:<watcher
  event id>` or `slack:<channel>:<message ts>`) plus a snapshot (source,
  type, title, author, body ≤ 500 runes, URL, ts, resource). Both write
  routes (`events/link`, `from-event`) resolve the key and snapshot through
  `resolveEventLink`:
  - An `ev:` key's snapshot is built by the server from `watcher_events`,
    enriched as the timeline is; any snapshot the client sent is ignored,
    so it stays truthful.
  - **Canonical Slack keys.** When that `ev:` event is a Slack thread event
    with an `external_ts`, the link is stored under
    `slack:<channel>:<external_ts>` instead (the channel is the resource
    id's part before `:`), so a message has one identity whether it was
    linked from the feed or from the thread view. `events/link` stores a
    server-built snapshot with `tasks.LinkEventReplace`, which overwrites
    a client snapshot the key already had. A Slack message is never stored
    under its `ev:` key.
  - A `slack:` key takes the client's snapshot, validated by
    `validSlackSnapshot` (400 otherwise): the key must be
    `slack:<channel>:<ts>` with both parts non-empty; the snapshot needs a
    title or a body, `resource_type` `slack` and a `resource_id` of
    `<channel>:<thread ts>` in the key's channel, and an empty or `http(s)`
    `url`. The server sets `source` `slack` and `type` `slack_reply`, and
    cuts the title to 200 runes.
- **Live or snapshot.** `liveEvent` finds the watcher event a link renders
  from: an `ev:` key's event (`watcherdb.GetEvent`) while it still exists
  with the snapshot's type, or a `slack:` key's message found by
  `external_ts` in a thread of that channel
  (`watcherdb.EventByExternalTS(conn, "slack", "<channel>:", ts)`). The detail's `event_links[].live` is that event, enriched;
  without one the UI renders the snapshot.
- **Activity merge.** `/api/tasks/activity` merges the task's own events
  (`taskEventToTimeline`: id `task:<event id>`, source `tasks`, resource
  `task:<task id>`, a human-readable title per event type, author `you` or
  `agent (<session>)`; `unread` and `can_mark_unread` by the feeds' rule,
  via `taskUnreadRow`) with the events of the task's linked resources. It
  is paged as the timelines are (`before`, `limit` ≤ 200, `next_cursor` the
  last row's ts, a short page the end). Every source is read before the
  cursor, at most `limit` rows plus every row tying its last one's ts: the
  task's events by `tasks.FeedEvents` (`feedEventsWithTies`, shared with
  `mergeTaskEvents`), each resource by the global timeline's query
  (`globalTimeline` with the resource filter, `archived` so an unfollowed
  resource still reads, and its own type as the source filter so no task
  events come in) — bookkeeping types left out as the timeline does. The
  merge is deduplicated by id, sorted newest first by `ts`, cut to `limit`
  and overfilled with every row tying the last kept one's ts, so the strict
  cursor never skips the rest of a same-second cluster; links' live events
  are enriched only after the cut. `filter=linked` renders EVERY
  event link: its live event, else a row built from its snapshot
  (`snapshotEvent`, whose id is the link key). A row is `linked_to_task`
  when its key is linked (`linkedKeyOf`: a Slack message's `slack:` key,
  any other event's `ev:` key), and `linked_key` names that key, so the UI
  unlinks a live Slack row by a key it could not derive from the row's id.
- **From an event.** `/api/tasks/from-event` titles the task from the event
  (a Slack message's first non-blank line, made plain text by `slackPlain`
  in `slackplain.go` — `<@U…|name>` → `@name` or `@user`, `<#C…|name>` →
  `#name`, `<url|label>` → `label`, `<url>` → `url`, `&lt;`/`&gt;`/`&amp;`
  unescaped — and trimmed to 120 runes), Focus-links the event's resource,
  and links the event, all in one transaction (`tasks.CreateFromEvent`).
  `path`, the worktree the user acted in, is added as a Focus worktree link
  only when that worktree does not already follow the resource (otherwise
  the task shows there implicitly).

### Task lists in the UI (`ui/src/components/tasks/`)

The spec (`docs/superpowers/specs/2026-10-21-tasks-design.md`) owns what a
list looks like; this is where its pieces live and the rules that are easy
to break.

- **Row unread highlight.** `TaskRow` reads `combined_unread_count ?? unread_count ?? 0`
  (the task's own unread plus its followed linked resources'; an older server
  sends only the own count). Above zero the row gets the worktree cards'
  `UNREAD_BOX_BORDER` and `UNREAD_BG` tint plus the "unread activity" dot;
  at zero it keeps a transparent `READ_BOX_BORDER` so rows don't shift. The
  list-level `/api/task-unread` feed still counts own task events only.
- **Files.** `components/tasks/` holds `TaskList` (sections, drag and drop,
  quick add at the bottom), `TaskRow`, `TaskStateCheckbox`,
  `TaskListToolbar` (an "Add task" button leading, with `onAddTask`; sort;
  and a "View options" popover with the In
  progress / Starred pins, show completed and include archived, the last
  disabled while completed tasks are off; there is no
  priority filter: Priority sort groups by priority), `TaskPriorityMenu` (the row's priority mark as a menu),
  `TaskQuickAdd`, `fitWidth.ts` (a closed Select sized to the option it
  shows — an ESTIMATE, because Mantine's Select is a readonly `<input>` with
  no intrinsic content width; `.task-fit-select` in theme.css prefers CSS
  `field-sizing: content` where the browser has it and falls back to the
  estimate elsewhere),
  `TaskCountBadge` (plus `openTasksLabel`) and
  `TasksSection.tsx` (the panel, below). `taskDrag.ts` holds the row's
  dnd-kit id (`task:<id>`; rows are the only drop targets) and turns a drop
  into `planDrop`'s arguments. All pure list logic — sections, sorting, filters,
  `openCount`, `planDrop` (what a drop does: reorder, star/unstar, change
  priority), `dueLabel`, `linkChip` — is in **`lib/taskSections.ts`**.
  `lib/taskList.ts` is unrelated: it toggles Markdown checkboxes in notes.
- **One pref, one key.** `lib/taskListPrefs.ts` stores sort, show
  completed, include archived, `pinInProgress` and `pinStarred` (both
  default `true`) AND `collapsed` (default `false`)
  as one JSON value under `worktree.taskList` in localStorage, each field
  validated on its own (a bad one falls back alone). The old `pinned` field
  is gone outright, with no migration: a stored `{"pinned":true}` parses to
  the defaults. `hooks/useTaskListPrefs.ts` reads it with
  `useSyncExternalStore` and tells its own tab's other lists on write (the
  browser fires `storage` only in other tabs). Every list on every page
  shares it, so collapsing is global: collapse on home and a selected PR's
  panel is collapsed too. The task modal's subtasks "Show completed" switch
  is its own value, `worktree.subtasksShowCompleted`
  (`lib/subtasksShowCompletedPref.ts`, default on), shared by every task.
- **The panel lives in one hook.** There is no Tasks tab and no Pin.
  `useTasksPanel(scope, { selectedResource? })` returns
  `{ panel, expanded }` for every page. `panel` is the always-shown task
  panel (`data-testid="tasks-panel"`, `data-level`), which the page renders
  in its flow just above its tab bar; `expanded` is whether it is expanded.
  `selectedResource` is the resource selected on the page (the worktree
  page's selection): its tasks are marked in the list (`data-selected-resource`
  on the row, a violet "this PR" tag, a link chip that shows only the other
  links) and quick add creates new tasks in it; the list itself stays
  scoped to `scope`. Three levels:
  - **normal** (the default): the summary "Tasks (<context>)", the list toolbar, and the list capped at `min(8 rows, 25dvh)` (`maxRows` on
    `TaskList`, `NORMAL_ROWS` = 8 in `TasksSection.tsx`), scrolling inside
    itself. When the capped list actually overflows (measured, so a list
    that fits offers nothing) a "Show all (N)" button sits under it, above
    quick add; N is the number of tasks the list shows. `useOverflow`
    re-measures when the capped box OR an inner content wrapper resizes
    (under a holding cap only the content grows), and when the list's shape
    (count, sections, labels) changes. While expanded it keeps its last
    answer instead of resetting, so "Show less" stays the same mounted
    button and keeps the keyboard focus.
  - **collapsed**: the saved global `collapsed` pref. One toggle at the
    left of the header, in every level, holds the chevron (right collapsed,
    down normal, double-down expanded) and the summary "Tasks (<context>)"
    plus the unread dot; it fills the header up to the toolbar and reaches
    into the panel's padding, so it is easy to hit. Only while collapsed
    does the summary add " · 2 in progress, 8 not started" (`openSummary`:
    a state with none is left out, "none open" when nothing is). `scopeContext` gives the context:
    "all", "this worktree", or "this PR / issue / thread / link". Clicking
    it cycles the levels: normal → expanded (as Show all) → collapsed →
    normal. Narrow, a list that fits (`TaskList`'s `expand.onOverflow`
    reports false) goes from normal straight to collapsed. Wide it still
    goes through expanded, which there also widens the column ("Widen task
    list"); the footer's Show all / Show less appears only for a list that
    overflows, so a widened list that fits has none. Its accessible name
    leads with the next action, "Show all tasks", "Widen task list",
    "Collapse task list" or "Expand task list", and carries the count and unread state (`Expand task list (3
    open, unread activity)`), with `aria-expanded`. It is the same mounted
    element in every level, so it keeps the keyboard focus. Collapsed, the
    toolbar, list and quick add are not rendered; otherwise the toolbar
    ("+ Add task", then "Sort:", a Select whose closed width fits the option
    it shows, and "Show completed") sits right-aligned beside the summary.
  - **expanded**: "Show all" removes the cap and the button reads "Show
    less". Wide, it also widens the panel's (right-hand) column: the home
    page and the worktree page split 4/8 instead of 6/6 while
    `useTasksPanel`'s `expanded` is set. Never saved: it is state keyed by
    `location | scope`, and a stale key is dropped while rendering, so
    navigating or changing scope is normal again without an effect (and
    coming back to the old key stays normal). A tab change keeps it, since
    tabs live in the query string, and so does selecting a resource: the
    worktree page's one panel stays mounted and in place through a
    selection. Collapsing, or a collapse arriving from another browser tab,
    also clears it.
  - **Unreads only** moves the panel too: turning it on collapses the
    panel, and turning it off puts it back to normal (`setUnreadOnly` writes
    `collapsed` through `setTaskListPrefs`, only when the value changes).
- **The panel scrolls with the content; the tab bar below it sticks.** The
  panel is never inside a sticky block. Where a page pins a header (sticky,
  `data-tooltip-layer="pinned"`) — the home page's right-column headers
  (Activity's `data-activity-header`, Resources' `resources-header`), the
  worktree page's `data-activity-header`, and the resource detail pane's
  `data-resource-tab-bar` around its `Tabs.List` — the panel sits just above
  it in the normal flow and scrolls away with the content, and the header
  (the tab bar, plus the activity filters that already ride with it) pins
  once scrolled to. On the resource pane the card scrolls away, and only
  the tab bar pins, at `stickyTop` with the same opaque md
  strip above it the card block had. Because nothing sticky holds the
  panel, no level — not even an uncapped expanded list — can fill the
  screen from a pinned header, so headers pin in every level, and nothing
  scrolls the page when the panel changes level. Each pinned header's
  opaque cover (`pinnedStyle`'s pulled-up padding) is no taller than the gap
  between it and the panel, so pinning never paints over the panel's
  bottom edge: the worktree page puts `md` (its cover) between them, the
  home page `sm` (over its column-padding cover), and the resource pane's
  tab bar carries that gap as its own padding (marginTop 0). The page
  tests assert the panel is not inside the sticky header and that the
  header stays sticky in every level. The Slack and link panes pin nothing.
  The resource panes render no task panel of their own: the worktree page's
  panel heads the content (narrow) or the right column (wide), then "← all
  resources", the card and the tabs.
- **A Slack thread that can't load keeps its tasks.** `SlackThreadPane`'s
  early returns (Slack watcher off, Slack not configured) keep their
  notice but render it through `withTasks`: the panel, then the notice, with
  no tab bar (there is no Linked tab there, since resolving links contacts
  the services). Tasks contact none, so watcher toggles never hide them.
- **Nothing moves when a drag starts.** An empty section is not rendered at
  all (no drop strip, even in Priority order), and group headers
  (below) are always rendered, not only mid-drag; rows never have padding before the grip (TaskRow's `pl={0}`).
  What a drag adds is drawn out of the flow (below). A drop therefore always
  lands on a row of a non-empty section. Inserting drop targets at drag start pushed the dragged row
  ~70px away from the pointer. `MeasuringStrategy.Always` keeps drop rects
  current. The grip shows on hover, on `:focus-within` (keyboard) and
  always under `@media (hover: none)` (touch), in `styles/theme.css`.
- **Where a drag starts.** dnd-kit's listeners sit on the whole sortable
  row; its attributes (focus, role, name) stay on the grip
  (`data-task-grip`). `taskDrag.ts`'s sensors gate each activator on
  `startsRowDrag`: the mouse (`RowMouseSensor`) starts anywhere in the row's
  own DOM, the title button included, except on `.task-row-control` (state
  checkbox, star, priority mark) or `.task-link-chip-nav`; touch
  (`GripTouchSensor`) and keyboard (`GripKeyboardSensor`) only on the grip,
  so a swipe still scrolls and Space/Enter still press the focused control.
  The "inside the row's DOM" check matters: React bubbles a portalled
  menu's or hover card's events to the row too. A click is not a drag
  (4px of travel first), and the click after a real drag is swallowed by
  dnd-kit, so the row and title still open the task.
- `TaskList.test.tsx` drives real drags through the `KeyboardSensor`
  (Space, arrow, Space) with a stubbed `getBoundingClientRect` that lays
  rows out 30px apart.
- **What a drag looks like** (classes in `styles/theme.css`). The row that
  follows the pointer is a `DragOverlay` copy on an opaque, lifted surface
  (`.task-drag-overlay`: the accent mixed into the card colour, plus a
  shadow) — not the panel's `.task-panel` wash, which is 6% over
  transparency and let the rows it passed over show through. The row's own
  slot becomes an empty dashed outline (`.task-drag-placeholder`,
  `data-dragging`; its contents `visibility: hidden`, so it keeps its
  height), never a faded copy: within a section the sortable moves that slot
  to where the row will land, and a translucent copy there overlapped its
  neighbours' text.
- **Landing line across sections.** A sortable only opens a slot inside its
  own `SortableContext`, so over another section nothing used to move.
  ResourceList solves the same thing by moving the card into the other
  group mid-drag (multiple-containers); tasks can't cheaply do that, since
  a task's section is derived from its star/priority. Instead
  `dropIndicatorFor` (`taskDrag.ts`) reads the landing spot off the very
  plan the drop will carry out (`dropPlanFor`): `{before: X}` draws a line
  on row X's top edge, `{after: X}` on its bottom (`.task-drop-line`,
  absolutely placed so it shifts nothing), and the target section gets
  ResourceGroup's dashed `isOver`-style outline (`data-drop-target`). It is
  recomputed on every `onDragMove`, since the before/after side follows the
  pointer within the hovered row. Within a section there is no line: the
  open slot already shows it.
- **Bands and the drop hint.** While a drag is on, every shown draggable
  section is a band (`data-task-band`: an inset outline and a faint wash)
  with a tag in its top-right corner naming it (`data-task-band-tag`:
  `★ Starred`, `Tasks`, `★ <PRIORITY_LABEL>`/`★ No priority` for Priority
  sort's starred groups, the priority's `PRIORITY_MARK` and
  `PRIORITY_LABEL`, or State sort's `TASK_STATE_LABEL`). The tag is absolutely placed and the band adds no
  border or margin, so starting a drag moves nothing. The tags stay put
  for the whole drag. What a cross-section drop will change rides on the
  dragged copy instead (`data-task-drop-hint`, `.task-drop-hint`, inside
  the `DragOverlay`'s `.task-drag-overlay`, absolutely placed just above
  its top-left corner so it sits next to the pointer and moves nothing):
  `dropIndicatorFor` carries the plan's `patch`, and `dropHint` words it
  ("Star"/"Unstar", "Set priority: X"/"Remove priority", "Set state: X",
  joined with ` · `), so the hint can't disagree with the drop. It was first
  drawn on the target section in place of its tag, far from the pointer.
- **Pins.** `pinInProgress` puts every open in-progress task (starred or
  not) in a top `in_progress` section; `pinStarred` puts the remaining
  starred open tasks in `starred` below it. Each section carries `pin`.
  Once any pinned section is shown, `groupHeaders` (`lib/taskSections.ts`)
  heads each group, In progress / Starred / Other tasks / Completed, with
  its count (`data-task-group-header`), above the group's first shown
  section, so Priority sort's split groups get one header each. With
  nothing pinned on screen there are no headers: one plain list. With a
  pin off its tasks stay in the ordinary sections, which then imply nothing about it: rest sections get
  `starred: false` only while Starred is pinned, and `state: "not_started"`
  only while In progress is pinned (everything left is not started, so a
  drop out of In progress sets that state). Priority sort splits each
  pinned group by priority (`in_progress:high` …); State sort drops its own
  `state:in_progress` while In progress is pinned.
- **Priority sort splits Starred by priority.** `buildSections` returns
  `starred:high`, `starred:medium`, `starred:low`, `starred:none` (each
  `starred: true` with its `priority`, master order within) ahead of the
  unstarred `high` … `none`; other sorts keep the single `starred`. With one
  Starred section, a drop there could star a task but say nothing about its
  priority, and the starred tasks weren't sorted by priority. Now
  `planDrop`'s patch falls out of the section: star and/or priority, each
  only when it differs, and `applyMove` applies both, so the row lands in
  its new group at once.
- **State sort splits the rest by state.** `buildSections` returns one
  `starred` (ordered by `byState`: in progress first, then master order),
  then `state:in_progress` and `state:not_started` (each `starred: false`
  with its `state`, master order within). `canDrag("state")` is true, and
  `planDrop` adds `state` to the patch when the destination's state
  differs (`DropPatch`). State is not an edit: `useTaskMutations().move`
  sends star/priority through `updateTask`, then the state through
  `setTaskState` (the row's state picker's API), then `moveTask`, and
  resolves to the task `setTaskState` answered, so `TaskList` offers the
  same undo toast as the picker (`taskUndoMessage.state`). A failure rolls
  back like any other move. Starred is one section here, ordered by state,
  so a reorder within it places by master order but the row still shows
  in its state's run of the starred block.
- **Drops are optimistic, twice over.** `applyMove` (`lib/taskSections.ts`)
  computes the list as the server will have it — the patch applied and
  every task re-ranked in its new master order, because display order
  follows `rank`, not array position (moving the task in the array alone
  changed nothing on screen, which was the old snap-back). `TaskList` sets
  it as its `pending` list in the same render that drops the overlay, and
  `pending` wins over the query — ResourceList's pattern — so a refetch
  landing mid-save (SSE fires after the star/priority update, before the
  move) can't flash the old order. `useTaskMutations().move` also writes it
  into every query of the scope synchronously: it starts
  `cancelQueries` first (cancelling reverts an in-flight fetch at once, so
  the write must follow it), and resolves only after its own refetch has
  landed, which is when `TaskList` clears `pending` (once no other save is
  in flight). A failure restores the cache snapshot, clears `pending` and
  shows the error in the list's alert.
- **`keepPreviousData` is scoped.** `useTasks` keys each query by scope
  plus `{completed, archived}`; toggling Show completed changes the key, and
  dropping to "Loading tasks…" would unmount the list's `DndContext`. So
  `placeholderData` keeps the previous data — but only when the previous
  query was the SAME scope (`sameScope`). Another worktree's or resource's
  tasks are never a stand-in for this one's.
- **Quick add's controls use `onMouseDown` + `preventDefault`.** The status
  picker, star toggle, priority picker and Add button only exist while the
  input is focused or has text. WebKit (Safari, and every iOS browser) does not
  focus a button on click, so the input's blur fired with no
  `relatedTarget`, collapsed the controls, and the click landed on nothing.
  Preventing the mousedown default keeps focus in the input; keep it on any
  control added there.
- **`.task-row-control` needs a host.** Its hover styling (theme.css) is
  scoped to `[data-task-row]` OR `[data-task-controls]`, so it outranks
  ActionIcon's own transparent-variant hover; the modal's title bar carries
  the second attribute, since it holds the same three controls. Watch
  `.task-priority-none`, whose `opacity: 0` is NOT scoped: a no-priority mark
  is invisible outside a host that reveals it. Under `[data-task-controls]`
  it is always 0.35 — the modal shows one task, with nothing to hover to find
  the control.
- **Row controls name their task.** The state checkbox is `State of
  “<title>”: In progress`, the star `Star “<title>”` / `Unstar “<title>”`
  with `aria-pressed`, the grip `Drag to reorder <title>`. The state menu
  marks the current state with `aria-current` and a check (Mantine fixes
  `role="menuitem"`, so no `menuitemradio`), and draws each option's
  checkbox (`StateBox`). The priority mark is a menu too
  (`TaskPriorityMenu`): High / Medium / Low / None, each with its mark and
  the current one ticked, saved at once through the task update. A task with
  no priority shows a faint `!` placeholder target, hidden at rest, opacity
  0.35 on row hover or focus-within and always under `(hover: none)`. Both
  menus are portalled, so their clicks must not bubble to the row (which
  opens the modal). Quick add's star keeps ONE
  label and lets `aria-pressed` carry the state.
- **Nothing is created completed.** Quick add's status picker offers Not
  started and In progress only, and `tasks.prepareNew` refuses `done` with
  `ErrInvalid` (a 400) however `state` reaches `POST /api/tasks`.
- **"+ Add task" reaches the quick add through a handle.** The toolbar and
  the list are different components: `TaskList` takes a `quickAddRef`, which
  `TaskQuickAdd` fills with a `TaskQuickAddHandle` (`useImperativeHandle`),
  and `useTasksPanel` holds the ref and hands the toolbar
  `onAddTask={() => quickAdd.current?.focus()}`. `focus()` scrolls the input
  into view (`block: "nearest"`) and then focuses it with `preventScroll`, so
  an expanded panel that leaves the input below the fold makes one jump, not
  two; focusing is what opens the controls. The button is only rendered with
  `onAddTask`, so the mini view's toolbar has none, and nothing renders it
  while the panel is collapsed.
- **Where quick add puts a task** (`quickAddAnchor` in `lib/taskSections.ts`):
  after the last visible open task in Custom, Priority and State sort, where
  the display is (per section) master order; in Due and Updated, after the visible
  open task last in MASTER order (greatest `rank`), since display order
  means nothing there. Its priority picker starts at the list's priority
  filter when one is on (`defaultPriority`), or a new task would be created
  straight into hiding.
- **Counts.** `TaskCountBadge` is the lime count, reading "N tasks" ("1 task") (dark text, never blue —
  blue is unread). It appears beside `UnreadBadge` on worktree cards,
  list resource cards and the home page's Resources rows (`AllResourceRow`)
  (`open_task_count`, absent = 0, titled "N open tasks"). The selected
  resource's detail card has none: the worktree's task panel above it shows the count. `useSSE` answers `tasks_changed` by
  invalidating `["tasks"]`, `["timeline"]` (task events ride in the
  activity feeds), `["worktrees"]` and `["resources"]`, so lists, feeds and
  badges all follow CLI and agent writes within the stream's 5s tick.

### Blockers

A task can be blocked by another task, a resource or free text. Blocking is
informational: it never stops a task being worked on or completed.

**Kinds** (`tasks.BlockerTask`, `BlockerResource`, `BlockerOther`) and how
each resolves:

- **task** resolves when the blocking task is done, or deleted (reason
  "done" / "deleted").
- **resource**: a PR resolves from the cached `watcher_resource_state`
  `"state"` (MERGED → "merged", CLOSED → "closed", OPEN stays unresolved); a
  Jira issue resolves when its cached `"status_category"` is `done` (reason:
  the cached `"status"` name, e.g. "Done" or "Closed"). Slack thread and
  link blockers never resolve themselves.
- **other** (free text), Slack and link blockers are resolved by hand:
  `tasks.ManuallyResolvable`, which is also the DTO's `manual_resolvable`.

`tasks.ResolveBlockers(conn, lookup)` owns task blockers and PR/Jira
resource blockers that are unresolved or were resolved automatically
(`resolved_auto`), on tasks neither done nor deleted. It never touches a
blocker the user resolved by hand, nor Slack, link or free-text blockers. It
writes resolve/unresolve rows and `system`-actor events and returns
`[]tasks.Resolution`. The lookup runs before the transaction because it
reads through the pool on other connections.

**Auto-unresolve.** A blocker that was resolved automatically but whose
source is no longer satisfied (a PR reopened, a Jira issue moved out of Done,
a blocking task reopened) is unresolved again by the next pass and its event
reads "Blocked again by …". A manual resolve is final until the user undoes
it. **Cycles:** adding a blocker that would close a cycle is refused
(`wouldCycle`; web 400 "would create a blocking cycle"), but an automatic
unresolve may re-form a mutual block (A blocks B, B blocks A). That is
accepted, since blocking never prevents completion: both tasks just show
blocked until one resolves.

**Where resolution runs.**

- Task blockers resolve inside the tasks package after commit
  (`resolveAfterWrite`, a pass with a nil lookup) in `AddBlocker`,
  `SetState` and `Delete`, so the CLI resolves them at once too.
  `AddBlocker`'s pass is `resolveAfterAdd`, which marks a resolution of the
  blocker it just added `on_add` (below). Nothing is
  handed on: the `system` events they write are what the notifier reads,
  whichever process wrote them. `initTaskHooks` points `tasks.Logf` at the
  server's logger.
- Resource blockers need the `StatusLookup` from
  `internal/webui/blocker_status.go`. The CLI leaves them to the next
  `worktree ui` pass.
- `s.resolvePass(opts)` resolves (`tasks.ResolveBlockersWith`), then runs
  `ReconcileHolds`. The poll loop runs it after every pass, even when a
  source failed, so states that poll just cached resolve at once; task
  writes run it too (`afterTaskWrite`, `afterBlockerAdd`). The lookup
  (`blockerStatusLookup`) reads only cached state from the DB.
  **`resolveMu`** holds for the whole pass, lookup included:
  `ResolveBlockers` re-reads each blocker in its
  transaction but acts on statuses its lookup read before it, so without
  the lock a web pass that read a PR as open just before the poll committed
  "merged" would unresolve it (and the next pass resolve it again,
  notifying twice). The CLI never looks resources up, so it can't race this
  way. `blockerLookupFor` is the test seam that replaces the lookup.
- **`on_add`.** A resolution made by the request that added the blocker is
  not news: `ResolveOptions.OnAddBlocker` marks that one blocker's
  `task_blocker_resolved` payload `"on_add": true`, and the Unblocked path
  skips it. The web add handler runs `s.afterBlockerAdd(id)` (an
  already-merged PR); `AddBlocker` itself does the same for a task blocker
  whose task is already done. Other blockers the pass moves are unmarked.
- **Resolution never contacts GitHub or Jira.** A PR or Jira blocker's
  resource is kept polled by its task's hold (below), and the watcher
  library's pollers cache its state (`watcher_resource_state`; the Jira
  poller rewrites every active issue's state, `status_category` included
  as of watcher v0.16.0, on each successful pass). `prBlockerStatus` and
  `jiraBlockerStatus` read that, so a resolution lags its source by at
  most one poll interval, and a disabled watcher only stops the cache
  moving. Unknown — never polled, or a Jira row cached before v0.16.0
  without `status_category` (until the next poll rewrites it) — means the
  blocker keeps its last state. The blocker DTO's `status_label` reads the
  same state.

**Holds and the subscriber-audit rule.** Every resource blocker of an open
task (resolved or not, Slack threads included, links excepted: nothing polls
a link for a status) keeps a `task:<id>`
subscription in `watcher_subscriptions` (`tasks.HoldSubscriber`), so the
resource is polled even when no worktree follows it. A hold's URL
(`holdURL`) is the lexically first URL the resource's blockers were pasted
from (`task_blockers.resource_url`, `BlockerTarget.URL`), else the URL the
DB knows for it (`watcherdb.ResourceURL`), else none (the pollers work from
the id). It need not match other subscriptions' URLs: as of watcher v0.16.0
`watcherdb.ActiveResources` lists each (type, id) once. It is decided once
per resource per reconcile, before any of its holds is written, so every
hold on a resource records the same URL, and a live hold whose URL is not
that is rewritten; a second reconcile writes nothing. `tasks.ReconcileHolds`
makes the live holds match exactly what is wanted (idempotent, serialised by
`holdsMu`, reviving the pair's tombstone) and runs after commit, never inside
`inTx`, because the watcher library opens its own transactions. A hold must
never make a resource look followed: **every query that means "followed by a
worktree"** (timelines, all-resources, archived detection, unread,
notifications, `resources.Load`) restricts to `worktree:` subscribers,
tombstones included. Only polling (`watcherdb.ActiveResources`) counts holds,
deliberately.

**The `system` actor.** Automatic resolutions and unresolutions are recorded
with `tasks.ActorSystem`; the timeline authors them "worktree". Unread rule
(`internal/tasks/unread.go`, `unreadActors`): a task event is unread when its
actor is not the user, i.e. `agent` or `system`.

**Unblocked notifications** are described under "Notifications".

**API and UI.** The routes and DTO fields are in the Tasks API notes
(`tasks_blockers_api.go`). The UI: `BlockersSection` in the task sidebar
(kind icon, label, status line from `status_label` / `resolved_reason`,
manual-resolve checkbox only where `manual_resolvable`, remove, and a "+ Add"
menu), `BlockerPicker` (Task picker excludes done tasks, the task itself,
tasks it blocks and tasks already blocking it; Resource picker uses
`LinkPicker`'s suggestions through the shared `SuggestPicker` and excludes
existing blockers; Other is free text), `BlocksSection` on the Details tab,
a "⛔ blocked" chip on task rows (tooltip lists the unresolved blockers;
never on a done task, which the server also never reports blocked),
`BlocksBadge` "⛔ blocks N" on resource cards and Resources rows
(`blocks_count`), and the `task_blocker_resolved` / `task_blocker_unresolved`
event labels in `eventMeta`.
Task states are labelled once, by `TASK_STATE_LABEL` in
`TaskStateCheckbox.tsx`.

**CLI** (`cmd/tasks_blockers.go`), thin wrappers over `internal/tasks`:
`tasks block <id> (--task <id> | --resource <ref> | --other <text>)` prints
the new blocker's id (a `--resource` URL is kept for the hold, and a
`wt:`/`.` ref is refused); `tasks unblock <blocker-id>` removes one; `tasks
resolve <blocker-id> [--unresolve]` resolves a Slack, link or free-text
blocker by hand. Each takes `--json`. `list --json` and `show --json` carry
`blocked`, `blocker_count` and `blocker_labels` (the web DTO sends
`open_blockers` objects instead; these labels are the event labels, "T4 Ship it" or "pr:o/r#4498", not display titles),
and `show` adds `blockers` and `blocks`, in JSON and text. A task blocker
resolves at once from the CLI; PR and Jira blockers wait for `worktree ui`.

### Task detail modal (`ui/src/components/tasks/modal/`)

One modal, mounted once in `App` as `TaskDetailModal`, driven by the `task`
URL param (`?task=<id>`) through **`TaskModalProvider`**
(`useTaskModal()` → `openId`, `open(id, { error?, event? })`, `close()`,
`notice`, `clearNotice()`, `focusEvent`, `clearFocusEvent()`). It throws outside the provider, so any test that renders a
`TaskList` (which calls it) wraps in one.

- **Activity tab badge.** The Activity tab wears an `UnreadBadge` (right
  section) reading `combined_unread_count ?? unread_count ?? 0`, absent at
  zero. `TaskDetail.linked_resources` is always an array; `TaskScope` has a
  `{ kind: "task"; id }` form (`GET /api/task-unread?scope=task&id=`).
- **History.** `open()` pushes a history entry and remembers that it did
  (`pushed`); `close()` then calls `history.back()`, so Back after close does
  not reopen the modal. A deep link or refresh (nothing pushed) is closed by
  replacing the URL without the param instead. `open()` while a modal is
  already open replaces, so one close still returns to the page underneath.
  Because `back()` is async, `close()` also records the search it is leaving
  and `openId` reads null while the URL still equals it. Consequence: **an
  in-app navigation from inside the modal must drop `?task=`**, which closes
  the modal and clears the pushed flag; a push that kept the param would make
  `close()`'s `back()` land on the wrong entry. A "Linked to" resource title
  opens that resource in the worktree following it (asking which when several
  do, `ChooseWorktreeModal`), and links externally when none does. Blocker
  labels and event "Open" links open in a new tab, worktree titles are plain
  text, and linked-event rows on the Details tab are inert. A failed delete reopens the task through `open(id, { error })`; the
  provider exposes it as `notice` and the modal's red Alert shows it.
- **Opened with an event.** Every feed row of a task event (home, mini,
  worktree page, a resource pane) calls `open(id, { event })` through
  `onOpenTask`; the home page opens it in place, never routing to the task's
  worktree or asking which (a task picked in search still routes,
  `useActivityPanel`'s `pickTask`). The event is held in provider state,
  keyed by task id (`focusEvent` is null for any other open task), and is
  never put in the URL: a refresh or a shared link reopens the task alone,
  and `close()` drops it. `TaskView` takes it once, opening on the Activity
  tab with it as `ActivityTab`'s `initialEvent`, then clears it; leaving the
  Activity tab drops it, so coming back doesn't reopen the details. If the
  task's detail 404s while `focusEvent` is set (deleted between render and
  click), `TaskDetailModal` keeps the task modal closed and shows the event's
  `EventDetailsModal` on its own, `editable={false}` (no Edit on a work log).
- **Activity rows open details, stacked.** A row on the Activity tab opens
  `EventDetailsModal` with `inTask` (no Make task; every other action stays)
  over the task modal; this task's own events open their details too, never
  the task again. The link toggles are siblings of the row, not inside it,
  so they never open details. A details action that navigates (go to
  worktree, open in diff) changes the path and drops `?task=`, which closes
  the task modal under the history contract above; Back returns to the page
  with the task open.
- **Mark all read** in the header (rendered while anything is markable) is
  `MarkAllReadButton` over the task's linked resources and the task itself;
  see "Unread". Its confirm modal is a layer over the task modal, and a
  preview row's details a layer over the confirm (`TimelineFeed`'s
  `EventDetailsModal` sits inside its provider), so Esc closes details, then
  the confirm, then the task. Its preview passes no `onOpenTask`, so this
  task's own event rows open their details there, never the task again.
- **Stacking and Esc** (`modalLayer.tsx`). Every open Mantine `Modal` closes
  on Escape from its own capture-phase window listener (it skips only a
  target marked `data-mantine-stop-propagation`), so with two modals open
  one Esc would close both. `useModalLayer(opened)` returns `topmost`,
  `zIndex` and a `layer`: a modal passes `closeOnEscape={topmost}` and
  `zIndex`, and wraps its children in `ModalLayerProvider`. A modal opened
  under no provider is a bottom layer and behaves as before. A modal opened
  inside a provider, at any depth, registers while open with its bottom
  layer's one stack, in opening order: the newest open layer is the only
  `topmost` one (the bottom layer is topmost only while its stack is
  empty), and each takes a z-index of Mantine's modal default (200) plus 1
  plus its place in the stack, so a later one paints over an earlier one
  whatever the order of their portals. So two siblings (event details and
  the Mark all read confirm, both over the task modal) still have one top,
  and one Esc closes exactly one modal. `useLayerTopmost()` tells a
  component whether the modal it sits in is on top; hotkeys gate on it
  (Mark all read's R on its owning modal, its confirm's Enter on the
  confirm itself), so a key pressed under a stacked modal does nothing
  behind it. The modals that use it are `TaskDetailModal`,
  `EventDetailsModal` and `MarkAllReadButton`'s confirm;
  `ChooseWorktreeModal` is not layered. (Mantine's own
  `Modal.Stack` needs the modals as siblings in one place, which these are
  not.)
- **Files.** `TaskDetailModal` (shell; keeps the last id mounted through the
  close transition), `TaskModalHeader` (state menu, star, priority menu,
  editable title, Mark all read — the first three are `TaskRow`'s own
  controls, in the row's order, so a task reads the same in a list and in its
  modal),
  `TaskSidebar` (Log work first, since it is the action the sidebar is most
  often opened for and not one of the fields; then state, priority, due,
  starred, and a Delete that asks inline
  "Delete? Yes / No" first and whose undo toast reopens the modal; the delete, its undo and its failure logic
  are in `TaskDetailModal`, the undo toasts in `tasks/taskUndo.ts`), and two tabs. `DetailsTab` stacks `DescriptionSection`, `SubtasksSection`,
  `LinksSection` (with `LinkPicker` and the pure `linkTargets.ts`) and
  `LinkedEventsSection`; `ActivityTab` shows the merged feed, whose rows open
  their details (above), with the feeds' `LoadMoreButton` (exported from `TimelineFeed`) after a full page.
  `useTaskActivity` is an infinite query under `["tasks", "activity", id, …]`
  returning a `TimelineResult`, built from `useTimeline`'s `flatten` and
  `pageCursor(TASK_ACTIVITY_PAGE_SIZE)`.
  `sectionAction.tsx` (`useSectionAction`) gives each section its own inline
  error alert. Data hooks are in `ui/src/hooks/useTaskDetail.ts` (`useTaskDetail`,
  `useTaskActivity`, `useTaskDetailMutations`, `useTaskFromEvent`).
- **Label.** The header renders the title as `Modal.Title` (a span inside
  the title's button, and a hidden copy while the title is being edited),
  so Mantine points the dialog's `aria-labelledby` at it and the dialog is
  named by the task's title. Mantine's `Modal` overrides an
  `aria-labelledby` passed to it, and an `aria-label` lands on its root, not
  on the dialog.
- **Activity refreshes.** `useSSE` invalidates every `["tasks"]` query on
  `events_new` and `tasks_changed`, and `invalidateQueries` refetches even
  fresh queries, so `useTaskActivity`'s 5 s `staleTime`
  (`TASK_ACTIVITY_STALE_MS`) alone would not stop a burst of events from
  refetching the feed once each. `useSSE` therefore leaves an activity feed
  fetched within that window alone and refreshes it once when the window
  ends. Task writes from the UI (`settleTaskWrite`) still refetch it at
  once.
- **Unsaved description.** `DescriptionSection` is dirty while its text
  differs from the saved description. It reports that through
  `onDirtyChange` (via `DetailsTab`) to `TaskDetailModal`, which keys it by
  task id; registers it with `useUnsavedChanges`; and keeps the draft in
  `sessionStorage` under `task-description-draft:<id>`. While dirty, an
  outside click does not close the modal, and the close button or Esc asks
  `window.confirm("Discard unsaved description?")` (discarding forgets the
  draft). Back can't be blocked in an SPA, so it closes the modal anyway;
  the kept draft is restored into the editor, with an "Unsaved draft
  restored" note, when the task is opened again. Save, Cancel and deleting
  the task clear it. Switching to the Activity tab unmounts the section but
  keeps the draft (and the dirty flag).
- **Optimistic updates.** `useOptimisticTask(id)` wraps `update`/`setState`:
  the patched fields are written to the detail cache at once and, on failure,
  only those fields are restored (a concurrent edit of another field
  survives). The mutation's invalidation refetches the truth either way, which
  is what fills `started_at`/`completed_at`. The description does NOT use it:
  it calls the mutation directly and patches the cache on success, since
  swallowing a failure would lose a long edit. Subtask add clears its input
  on send and restores the text on failure only if the input is still empty.
- **Event links.** A task links an event by key: `ev:<watcher event id>` or
  `slack:<channel>:<message ts>`, each stored with a snapshot (see "Task
  detail API"), so the link outlives watcher pruning. Keys are derived in
  **`lib/taskEventKey.ts`**: `eventTaskKey` classifies by prefix, because
  watcher event ids are opaque UUIDs. `task:`, `ev:` and `slack:` ids and
  `source === "tasks"` are NOT watcher events (null); any other non-empty
  id is. `slackMessageKey` / `slackMessageSnapshot` build the Slack side
  (title = the first non-blank line made plain text by `mrkdwnToPlain` in
  `lib/mrkdwnPlain.ts` — the server's `slackPlain`, plus display names from
  the thread's users — up to 120 runes; `type` `slack_reply`; `ts`
  converted to ISO). Linking a Slack message's watcher event by its `ev:`
  key is stored under its `slack:` key by the server, so the client never
  computes a second key. The Activity tab links by `eventTaskKey` and
  unlinks by the row's `linked_key` (the key the server says it is stored
  under: a live Slack row's `slack:` key), which also lets snapshot rows in
  "Linked events" be unlinked.
- **"＋ Task".** `components/tasks/useMakeTask.ts` (`useMakeTask`,
  `useMakeTaskFromEvent`) calls `useTaskFromEvent`, then `open(d.id)`; a
  failure is a toast. `EventRow` and `TimelineFeed` take an `onMakeTask`
  prop (pages supply it; they don't use the modal provider themselves, so
  their tests and `SearchSuggestions` need none); Slack messages use
  `ThreadActionsContext.makeTask`. The button overlays the row's top-right
  corner on hover/focus; while hidden it has `pointer-events: none`, so a
  tap can't hit it unseen, and where nothing can hover
  (`useMediaQuery("(hover: none)")`) it is always shown.
- **Row click guards.** `TaskRow` takes `onOpen`; `TaskList` supplies it from
  `useTaskModal()` (the drag overlay's copy gets none and is inert). The title
  is a real `<button>`. The grip wrapper, star and link chip call
  `stopPropagation` (`keepFromRow`) so they don't open the modal.
- **Task link chips navigate.** `linkChip` returns `worktree` for a worktree
  chip and `target` (`{ worktree, resource }`) for a resource chip that some
  worktree follows (the link's `worktrees`): the list's own worktree when it
  is one of them, else the first. Either makes the chip a `<button>`
  (`task-link-chip-nav`, hover style in `styles/theme.css`): a worktree chip
  opens `/worktree/<path>`, a resource chip opens
  `/worktree/<path>?<resourceParam>`, the same URL a resource
  row's worktree button builds, which selects it there. An unfollowed
  (archived) resource chip and "🔗 N linked" stay inert.
- **Task links name cmux workspaces and preview on hover**
  (`components/tasks/LinkHoverCards.tsx`). A worktree chip on a task row,
  and a worktree or implicit-worktree row in the modal's "Linked to", shows
  the worktree's first cmux workspace (`WorkspaceLabel`: colour bar, then a
  title that truncates) when it has one. Hovering a worktree link opens
  `WorktreeHoverCard`, which shows every workspace in full, then the
  worktree's name and path. The path shows `~` for the home directory
  (`lib/tildify.ts`, mirroring the server's `tildify`), using the `home`
  field that `GET /api/session` now includes. Hovering a resource link opens
  `ResourceHoverCard`: `AllResourceSummary`, the Resources tab row's body,
  read from the shared `["resources", "__all__"]` query. A resource no
  worktree follows isn't in that list, so its card just says so. Hover-card
  dropdowns stop click propagation, because a task row opens its modal on
  any click that bubbles up to it, including clicks inside portals.
  `TaskStateCheckbox` guards its trigger AND `Menu.Dropdown`: the dropdown is
  portalled out of the row's DOM, but React still bubbles its events through
  the component tree, so a pick would otherwise open the modal. The guard
  lives in the component, not a row wrapper, so the modal header's reuse is
  covered. The click that ends a drag is suppressed by dnd-kit itself (a
  capture-phase listener for 50ms). `TaskQuickAdd` gets "Add & open"
  (`onOpen`): create, clear, then open; Enter and Add still stay.

## Notifications

Per-worktree "Notify on all" and per-resource "Notify on new events" toggles.
New events for a notifying resource become a desktop notification: through
`cmux notify` while cmux features are enabled (`cmuxEnabled`, see "cmux
integration"), otherwise from exactly one browser tab per login session. The
mode is decided per delivery, not once per process, so the Settings toggle
switches it immediately; tabs learn it from `GET /api/session`'s
`notify_mode`, which the toggle invalidates. A page the **mac app** hosts is a
browser-mode candidate like any other, but it cannot show a notification
itself: the app shows it on the page's behalf, over a reply channel, and hands
back the click (see "Native notifications" under "Mini view and mac app").

**Storage — `internal/notifyprefs`, table `worktree_notify`.** A row means
on; the row with an empty `resource_type`/`resource_id` is the worktree-wide
toggle. Keyed by `wdb.Subscriber(path)`. The two kinds are independent, so
turning "Notify on all" off restores the per-resource choices underneath.
`resources.Remove`/`RemoveAll` delete the matching rows (every
`registry.Unregister` caller also calls `RemoveAll`). DTOs expose them as
`worktreeSummary.notify_all` and `resourceDTO.notify` (explicit only; the UI
shows `notify || notify_all`).

**Notifier — `notifier.go`, `notify_scan.go`.** `StartNotifier` (started by
`worktree ui`, 5s) keeps its own cursor over `watcher_events`; it does not
hook the pollers, which write straight to the DB. The cursor is the newest
`ts` plus the `(id, ts)` rows already read, and every pass re-reads a 30s
lookback window behind it: `ts` has one-second resolution, and the watcher
stamps it from the wall clock before its write commits, so a write that waited
on the SQLite lock can land behind a cursor that already moved on. Keyed by
`(id, ts)` because the watcher reuses a CI bundle's ID and restamps its `ts`.
It starts at `MAX(ts)` with the window pre-marked seen, so a restart never
replays a backlog, and it advances whatever delivery does — nothing is
retried. A cursor that failed to initialise is never read with (it would
start from the beginning of time); each pass retries the initialisation
instead. As a backstop against any flood, a pass that would fire more than
`notifyMaxPerPass` (5) notifications sends one "New activity — N resources
have new events" summary instead, targeting the worktree if they share one
and nothing (home page / untargeted cmux) if not. A busy tab stream is waited on (up to the ack timeout) rather than
treated as a decline, since one pass can produce several batches at once. `watch_started`, `watcher_error`,
`ci_pending` and `ci_workflows_pending` never notify, and neither do the
user's own events (`selfid.NotMineSQL`; see "Unread"). Matching goes through
`resources.Load`, so only resources the worktree actively tracks count. One
batch per (worktree, resource): title = the resource's key + custom name or
title, subtitle = worktree name, body = newest event's title + "(+N more)".

**Task events** notify through the same pass and delivery
(`readNewTaskEvents` / `notifyTaskBatches` in `notify_scan.go`). The cursor
has a second field, `taskID`: the newest `task_events.id` read. That id is an
AUTOINCREMENT integer assigned under SQLite's single write lock, so ids commit
in order and `id > cursor` needs no lookback window. `initNotifyCursor` sets it
to `MAX(id)` together with the watcher cursor, so a restart never replays
task history and a failed initialisation retries both. Every row past the
cursor advances it. Agent events of non-deleted tasks notify through this
per-worktree path; `system` blocker events never do, since they go through
the Unblocked path below or are dropped; the user's own never notify. A worktree is notified when the task is
in its scope (`tasks.BuildScopeIndex`: linked directly, implicitly or by the
archived fallback) AND it has "Notify on all", or "Notify on new events" on a
resource the task links that the worktree tracks (`resources.Load`). A global
task is in no worktree's scope, so it notifies nobody. One batch per
(worktree, task): title = the task's title, subtitle = worktree name, body =
the newest event's `taskEventToTimeline` title + "(+N more)", tag =
`notifyTag(path, "task", <id>)`, with `resource_type` `task` so a browser
click opens `?task=<id>` over the worktree (`lib/browserNotify.ts`) and a cmux
banner switches to the worktree's workspace. The command placeholders are
`$event` = the body, `$resource` = `T<id>: <title>` (title cut to 40 runes)
and `$description` = the newest event's title. The two sources are read and
matched independently (a failure in one never holds back the other), and
their batches are merged before the `notifyMaxPerPass` check, so a flood of
either or both folds into one summary, which names "resources", "tasks" or
"resources and tasks".

**Unblocked notifications** (`notify_unblock.go`). A blocker that resolves
on its own notifies through a dedicated path. Its source is the same
task-event scan: `readNewTaskEvents` splits off every `system`-actor
`task_blocker_resolved` with payload `auto: true` and no `on_add`, whoever
made it — the poll loop's `resolvePass`, a web write's
`afterTaskWrite`, or the tasks package's own `resolveAfterWrite` inside a CLI
process. A CLI-made resolution notifies only while `worktree ui` is running:
the notifier's task cursor starts at `MAX(id)`, so events written while it
was down are never read. An `on_add` or `on_undo` resolution notifies nowhere. All `system`
blocker events (resolves and unresolves) are kept OUT of the per-worktree
task path, so a resolution never notifies twice and never goes through the
per-worktree or per-resource toggles; an automatic unresolve never
notifies at all. Only the global "Enable notifications" switch applies (in
`deliver`), along with the delivery mode and custom command like any other
notification.

Each found event is **held** in memory (`Server.unblockPending`) for
`unblockHoldDefault`, counted from when the notifier sees the event (not from
the resolution). The hold is `UNDO_WINDOW_MS` + 5s = 15s (the notifier's scan interval), so an undo made through the toast always lands before a notification. Then
`unblockStillStands` re-checks it: an event that is gone (an undo deleted
it; an undo deletes the events it cascaded), whose task is deleted, or whose
blocker (the payload's `blocker_id`) was removed or is no longer resolved is
dropped silently. Held items
do not survive a restart: the new cursor starts past their events, so a
resolution in the last 15s before a restart never notifies. Due items join
the pass's other batches before the `notifyMaxPerPass` check, so they count
toward the summary. `unblockHold` and `notifyNow` are the test seams for the
window and the clock.

The notification: title = the task's current title; body = "Unblocked:
<label> <reason>" (`unblockedText`, also the timeline's title for the
event): a resource label is its short ref ("#4498", "ABC-1"), a task's
"T<id> <title>", and a task blocker's reason reads "is done" or "was
deleted"; a PR's or Jira issue's reason ("merged", "closed", a status name)
is appended as is. `resource_type` is `task`, so a click opens
`?task=<id>`. Target, in order: the worktree of the task's FIRST Focus
link, if that is a registered worktree or a resource some worktree follows
(`resources.Load`, the first in registry order); else the first worktree in
registry order whose scope holds the task (`tasks.BuildScopeIndex`); else
untargeted (cmux: the UI server's own workspace; browser: `/?task=<id>`,
the modal over the home page). The tag is per event
(`…|task:<id>|unblocked:<event id>`), so two unblocks of one task never
replace each other.

**Delivery mode** is chosen per delivery (`notifyMode`, never cached):
`cmuxEnabled()` (cmux reachable AND the Settings toggle on; not `InPane` —
the server drives cmux from wherever it runs) → `cmux notify
--workspace <id>` for the worktree's matched workspace, so clicking the banner
switches to it; with no match it posts untargeted (the UI server's own
workspace). Failures are logged and dropped. Otherwise browser mode. The mode
is `notify_mode` on `GET /api/session`.

**Browser mode — `tabs.go`.** Each tab makes a random ID per page load
(`lib/tabId.ts`) and opens the stream with `tab`, `route` and `visible`, so
registration happens in the same request (a presence POST racing it would
404). `POST /api/tabs/presence` updates route/visibility on navigation,
`visibilitychange` and `focus`. Per batch and per session, candidates are
ordered: that worktree's detail page, then the home page, then any tab;
visible before hidden, then most recently active. The first gets the
`notification` message and must ack: `shown:false` (no permission / no API)
moves on at once, silence moves on after 5s — a frozen background tab keeps
its stream open but never runs the handler. Each offer has its own
notification ID, so a late ack can't be mistaken for the current one, and the
`tag` (`worktree:<path>|<type>:<id>`) makes the browser replace rather than
stack a duplicate. A reconnect re-registers the same tab ID; the old stream's
deferred cleanup only removes its own registration. Tab IDs are bound to the
session that registered them.

**Test notification.** `POST /api/notify` turning a toggle on delivers
"Notifications on" through the active path (browser: the caller's session,
the caller's tab first). Links are refused: they are never polled.

**UI.** `NotifySwitch` is the shared switch; in browser mode it asks for
permission on the enabling click, and while on it says so when THIS browser
blocks or hasn't allowed notifications (with an Allow button) — a toggle set
from another device does nothing here until allowed. The worktree page header
has "Notify on all" beside "Unreads only"; the detail card has "Notify on new
events" ("Notify on new messages" for a Slack thread), disabled with an explanation while "Notify on all" is on.
`NotifyBell` marks list cards: filled = explicit, outlined/dimmed with a stack
badge = inherited from "Notify on all". The home page shows one inherited bell
on the worktree card when "Notify on all" is on, else an explicit bell at the
end of each notifying focus resource's first line. `useSSE` shows a received
notification and acks; clicking it focuses the tab and navigates to the
worktree with the resource selected (`lib/browserNotify.ts`).

`browserNotify` builds the target by `resource_type`: a task notification
opens `<worktree>?task=<id>` (the modal over the worktree), a resource
notification `?resource=<key>`, and a worktree-wide one (summary or test)
the bare worktree. Navigation compares and writes only the param of its own
kind (`resource` or `task`) and keeps the other, so a resource notification
never closes an open task modal and a task one never drops the resource
selection. A worktree-wide notification clears both, closing the modal.

**Global switch and custom command — `notify_command.go`.** The Settings
modal's Notifications tab edits `notifications.*` in worktree's config.yaml:
`disabled` ("Enable notifications", default on), `command_enabled` (default
off) and `command` (unset = `config.DefaultNotifyCommand`). Saving applies
them live through `SetNotifications`. With notifications off, `deliver` does
nothing at all — the notifier's cursor still advances, so turning them back on
never replays what happened meanwhile — and `GET /api/session` reports
`notifications_enabled: false`: every `NotifySwitch` is then disabled with
"Notifications are disabled in settings" (showing its stored state, which is
untouched) and every `NotifyBell` renders nothing. The modal invalidates
`["session"]` when the switch changes.

With the command on, `deliver` also runs it, once per notification (summaries
and test notifications included), under `sh -c` in a goroutine with a 30s
timeout; failures are logged with their output. The placeholders `$event`,
`$resource`, `$description`, `$worktree` and `$cmuxtitle` are **environment
variables**, never spliced into the command text, so event text such as
`$(…)` is expanded as a value and never run. `notifyBatch` carries them:
`Event` (the newest event's title + "(+N more)"), `Resource` (key + name cut to
40 runes), `Description` (the newest event's `body` on one line, cut to 200
runes). `$worktree` is the directory name; `$cmuxtitle` is the matched
workspace's `DisplayTitle()`, empty with no workspace or cmux features off.

## CRITICAL GOTCHA: subscriber canonicalization

**`watcher_subscriptions` rows are keyed by `wdb.Subscriber(path)`
(`internal/db`), NOT by `"worktree:" + path`.** `wdb.Subscriber` does
`filepath.Abs` → `filepath.EvalSymlinks` → `filepath.Clean` on the path. On
macOS (`/tmp` → `/private/tmp`, symlinked home directories, etc.) or with
symlinked worktree paths, a naive `"worktree:" + rawPath` string will **not**
match the stored subscriber — the query silently returns zero rows instead of
erroring.

**Every place that builds a subscriber string, or joins the `worktrees`
table (raw paths) against `watcher_subscriptions` (canonical subscribers),
must go through `wdb.Subscriber(path)`.** This bit the Phase 2 build
repeatedly (it was flagged and fixed across Tasks 2, 3, and 4 — see
`latestEventTSForSubscriber`, `handleWorktreeTimeline`, `worktreesWatching`,
and `isWorktreeStale`, all of which canonicalize via `wdb.Subscriber`). If you
add a new endpoint or query that needs to map a worktree path to its
subscriptions, follow the same pattern — build a `map[canonicalSubscriber]branch`
from `registry.List` (canonicalizing each path with `wdb.Subscriber`) rather
than doing the join in raw SQL against `worktrees.path`.

## Polling model (in-process only)

There is no external scheduler for the UI's poller (unlike agent-handler's
launchd/cron-scheduled one-shot watcher commands). `worktree ui` runs a
single in-process loop for as long as the server is up:

- **Interval loop**: `StartPolling(2 * time.Minute)` (called from
  `runUI`) does an immediate poll, then one every 2 minutes, until `stop()`
  is called (deferred in `runUI`, so it stops when the process exits).
- **Poll-on-view-if-stale**: `POST /api/worktrees/poll?path=` (called by the
  frontend when a worktree detail page mounts — see `useWorktreeDetail`)
  polls only if `isWorktreeStale(path, time.Minute)` — i.e. the worktree's
  newest event is more than 1 minute old (or it has none).
- Both call `safePollAll()`, guarded by `pollInFlight` (an `atomic.Bool`): if
  a poll is already running, the second caller no-ops immediately rather than
  queuing or blocking.
- **Accepted tradeoff**: the DB goes stale whenever the server isn't running
  (no server = no polling). This is intentional — there's no background
  daemon.
- `pollAll` polls all active `pr`, `jira`, and (as of Phase 4) `slack`
  resources (via `watcherdb.ActiveResources`), skipping (with a log line, not
  an error) any source whose credentials aren't configured. Slack threads are
  polled via `github.com/mturley/watcher/slack`'s `Poll(db, auth, threads,
  logger)` — the same library entry-point shape as `wgithub.Poll`/`wjira.Poll`
  — which writes `slack_reply` timeline events (`watcher_events`) for new
  replies and refreshes `watcher_resource_state` for each thread. This is
  separate from worktree's own live-tab `internal/slackpoller`, an in-memory
  SSE poller that only runs while a Slack thread is open in the UI; `pollAll`
  keeps Slack threads current even when no tab is open, same as PRs/Jira.
- **Slack backfill on follow**: `resources.Add` subscribes Slack threads
  with `SubscribeOpts{Backfill: true}` (PRs and Jira issues without). A
  thread's first poll then records `watch_started` stamped at follow time,
  a `slack_thread_root` for the thread's first message (its own event
  because `watch_started` is bookkeeping, hidden from feeds, unread and
  search; titled `Thread started by <author>: …`, keyed `slack:` like a
  reply), plus a
  `slack_reply` for every earlier reply (up to the 200 messages
  `conversations.replies` returns), each stamped with its **send time**, so
  search finds pre-follow messages and history sits at the right point in
  the timeline. Later replies are stamped with the wall clock, because the
  notifier reads `ts` near its cursor. Unread needs nothing extra: Slack
  events compare their `external_ts` against the mirrored `last_read` (see
  "Unread"), so a backfilled reply is unread exactly when Slack says so.
- **Slack event bodies hold the whole message**: a `slack_reply` or
  `slack_thread_root` body is `Author: ` plus the full text (mentions
  resolved, line breaks kept), so search matches any of it. Titles name
  the author (`Message from <author> in <thread>`, `Thread started by
  <author>: <thread>`; the plain forms when the name didn't resolve), so the
  activity row and the details modal show the body without its `Author: `
  prefix (`slackMessageText`). `slackEventTitle` rebuilds both titles at
  display time from the event's author and the thread's current name.
  (`watch_started` also carries the full root, but it is hidden from search.)
  Titles and the cached thread title stay at the 60-rune preview. The
  activity row clamps the body to two lines; notifications truncate it.

## Watcher log

A read-only diagnostic view in its own **Watcher logs** modal
(`watcherlog/WatcherLogsModal`, opened by `WatcherLogsButton` in every page
header and the mini view; see "Header actions") showing what the watcher library's
pollers have been doing, across every watched resource. Two sub-tabs: **Watcher
log** (poll lifecycle rows and HTTP request rows, narrowed by the same
single-select `ResourceTypeFilter` toggles as the activity feeds — none on shows every
source) and **Resource status** (per-resource last attempt / success / error).
Backend: `internal/webui/watcher_log_api.go`.

Data comes from tables written by watcher library **>= v0.13.0**
(`watcher_poll_log`, `watcher_poll_log_resources`,
`watcher_resource_poll_status`). The library's pollers write them and prune
them at the end of every `Poll` (7 days / 50,000 rows); worktree only reads.
`poller.go` additionally writes "not configured" warn rows when a source's
credentials are missing.

### Routes

- `GET /api/watchers/resources` -> `{resources: watchedResourceDTO[]}`, every
  resource with a live worktree subscription. Each DTO: `type`, `id`, `url`,
  `name`, `worktrees`, `status` (`ok` | `error` | `never`), `last_attempt`,
  `last_success`, `last_error`, `error_message`, `detail`,
  `resource_updated_at`. Errored resources sort first.
- `GET /api/watchers/log` -> `{entries: pollLogEntryDTO[], has_more}`.
  Params: `source` (repeatable: `github|jira|slack`), `level`
  (`info|warn|error`), `after_id`, `before_id`, `limit` (1..500, default 200).
  Entry DTO: `id`, `ts`, `source`, `level`, `kind`, `message`, `method`,
  `endpoint`, `http_status`, `duration_ms`, `bytes`, `error_body`, `resources`
  (`{type,id,name}[]` tags).

There is no per-worktree or per-resource scoping. With `after_id` the page is
the **oldest** rows after the cursor and `has_more` means more *newer* rows
exist; otherwise the page is newest first and `has_more` means older rows
exist.

### Only while the modal is open

`WatcherLogsModal` renders its body only while open, and its
sub-tabs use `keepMounted={false}`, so only the visible one polls. The Watcher
log polls every **3 s** using `after_id` (new rows surface as an "N new" pill
when scrolled away from the top); Resource status refetches every **10 s**.
Nothing is fetched on page load, and `/api/stream`, `/api/watchers` and
existing page queries are unchanged. Fetch failures render inline error
states. Frontend:
`ui/src/components/watcherlog/{WatcherLogsButton,WatcherLogsModal,LogTab,ResourceStatusTab}.tsx`,
`ui/src/lib/watcherLog.ts`.

## Frontend structure (`ui/src/`)

- **`api/client.ts` + `api/types.ts`** — the typed API contract. `types.ts`
  interfaces (`WorktreeSummary`, `TimelineEvent`, `TimelineResponse`,
  `ResourceDTO`) **must match the Go DTOs field-for-field** (same JSON key
  names) — this is the single source of truth for what the frontend expects
  back from each endpoint listed above. `client.ts` exports `api.worktrees`,
  `api.globalTimeline`, `api.worktreeTimeline`, `api.worktreeResources`,
  `api.pollWorktree`, `api.setResourceMeta`, `api.addResource`,
  `api.removeResource`.
- **Hooks** (`ui/src/hooks/`):
  - `useWorktrees()` — `useQuery(["worktrees"], api.worktrees)`.
  - `useGlobalTimeline(archived)` / `useWorktreeTimeline(path, resource?)`
    (`useTimeline.ts`) — query keys `["timeline","global",archived]` /
    `["timeline","worktree",path,key]`, where `key` is `""` for the
    unfiltered timeline or `"<type>:<id>"` when a `resource` (`{type, id}`)
    is passed. Including the resource in the query key means switching the
    selection is a normal cache-keyed fetch, and switching back to
    unfiltered is a cache hit rather than a refetch. `resource` is passed
    straight through to `api.worktreeTimeline` as the
    `resource_type`/`resource_id` query params (see the HTTP API table).
  - `useWorktreeDetail(path)` — fires `api.pollWorktree(path)` on mount
    (poll-on-view), and if the response says `polled: true`, invalidates
    `["timeline","worktree",path]` and `["resources",path]`; also runs
    `useQuery(["resources",path], api.worktreeResources)` and reuses
    `useWorktreeTimeline(path)` (unfiltered — resource filtering happens
    separately, in `ResourceDetailPane`).
  - `useSSE()` — connects to `/api/stream`; on `events_new`, invalidates the
    `["timeline"]` and `["worktrees"]` query key prefixes so React Query
    refetches. Auto-reconnects (3s backoff) on error. This is a pure
    invalidation signal — it carries no event payload itself. Over plain
    HTTP it disconnects while the tab is hidden; see "SSE" above.
  - `useIsWide()` (`useIsWide.ts`) — **the single responsive breakpoint
    predicate for the whole app.** Wraps Mantine's `useMediaQuery` at
    `(min-width: 48em)` (Mantine's `sm`, matching the existing `Grid` `sm`
    breakpoints) with `getInitialValueInEffect: false` so the first render
    already reads `matchMedia` instead of guessing narrow-then-flipping.
    Every layout that needs to branch on viewport width (currently
    `HomePage` and `WorktreeDetailPage`) calls this rather than its own
    `useMediaQuery`, so all of them flip at the same width, and tests have
    exactly one thing to control (`testing/viewport.ts`'s `setViewport`,
    see "Testing note" below) instead of one `matchMedia` mock per
    component.
  - `useSelectedResource()` (`useSelectedResource.ts`) — the selected
    resource, stored in the URL as `?resource=<type>:<id>` rather than
    component state. Returns `{ selected, select, clear, toggle }`, where
    `selected: ResourceKey | null` (`ResourceKey = { type, id }`,
    `lib/resourceKey.ts`). Keeping selection in the URL makes it
    deep-linkable, survives a refresh, and is undoable via the browser back
    button; it is also the single source of truth shared by the
    wide-viewport highlighted card and the narrow-viewport drilldown (see
    below), so resizing the window swaps *presentation* without disturbing
    *what* is selected. `serializeResourceKey`/`parseResourceKey`
    (`lib/resourceKey.ts`) do the encode/decode: the id is
    percent-encoded, and parsing splits on the **first** colon only,
    because a Slack resource id is itself `channel:threadTs` — everything
    after the first colon belongs to the id. A link built by hand uses
    `resourceParam(key)` (`resource=<encodeURIComponent(serialized)>`), never
    `serializeResourceKey` interpolated directly: it must match what
    `URLSearchParams.set` writes, or an id holding a literal percent-escape
    (a link URL with `%20` in it) reads back decoded and selects nothing.
    A malformed or stale
    `?resource=` value degrades to "nothing selected" rather than
    throwing.
  - `useResourceTab(tabs)` (same file) — the selected resource's active
    tab, as `?tab=<name>` (absent = the default, `tabs[0]`; an unknown value
    reads as the default). Both detail panes use it (`["activity",
    "linked"]` and `["thread", "linked"]`). Tab switches push history
    entries, so back/forward step through them as well as through
    selections; `select` and `clear` drop `?tab=`, so a newly selected
    resource opens on its default tab while back returns to the tab you
    left. Automatic switches (a Slack message focus bringing the Thread tab
    forward) pass `{ replace: true }` so they don't add a step. Tests that
    switch tabs must reset the URL in `beforeEach`.
  - `useTasks(scope, {completed, archived})` / `useTaskMutations(scope)`
    (`useTasks.ts`) — task lists under query keys rooted at `["tasks"]`
    (`taskScopeKey`), with optimistic reorders. `useTaskListPrefs()` — the
    one global task-list preference, `collapsed` included. See "Task lists
    in the UI" above for both.
- **Pages** (`ui/src/pages/`):
  - `HomePage.tsx` — worktree list + global timeline + archived toggle. On
    wide viewports these render side by side in a `Grid`; on narrow
    viewports (per `useIsWide()`) they render as a `Tabs` ("Worktrees" /
    "Timeline") instead, since the two panes stacked vertically would push
    the worktree list far off-screen.
  - `WorktreeDetailPage.tsx` — resolves the path from the wouter route,
    renders the shared `WorktreeCard` (see below) as a page header, an
    "Overview"/"Slack" `Tabs`, and inside "Overview": `ResourceList`
    (Focus/Related sections, selection-aware) plus either the scoped
    `TimelineFeed` or a `ResourceDetailPane` for the selected resource — see
    "Responsive resource selection" below for exactly how those combine.
- **Components** (`ui/src/components/`): `WorktreeList`,
  `WorktreeSortControl` (see "Worktree list sorting" below), `TimelineFeed`,
  `EventRow`, `ArchivedToggle`, `ResourceList` (splits into Focus/Related by
  `r.primary`, selection-aware), `ResourceCard` (see "Rich resource cards"
  below), `WorktreeCard` and `ResourceDetailPane` (see "Responsive resource
  selection" below). Every on/off switch (`UnreadOnlyToggle`,
  `ArchivedToggle`, `NotifySwitch`) renders `Toggle`, the
  one place their size is set — use it rather than Mantine's `Switch`.
  `components/tasks/` is the task lists, their always-shown task panel
  (`TasksSection.tsx`'s `useTasksPanel`) and `TaskCountBadge` — see
  "Task lists in the UI" above.
- **Jobs** (`lib/jobsStore.ts`, `components/jobs/`): `jobsStore.ts` holds the
  tab's jobs (oldest first), fed only by the stream's `jobs` / `job` events
  (`useSSE`), with the `useSyncExternalStore` hooks `useJobs` / `useJob`. It
  also keeps two pieces of tab-local state: which jobs a modal in this tab is
  showing (`attachJob`, counted, so a toast stays hidden until the last modal
  detaches) and which modal is open (`openJobModal(job)` keeps the job as it
  was then, read with `useOpenJobModal`).
  `JobToasts` (mounted in `App.tsx`) is one toast per visible job, hidden
  while attached: a spinner beside the title while the job runs and one on
  each running step (`JobStepper`), the question on a
  `needs_answer` job (clickable, and with an explicit "Answer" button), "Open
  worktree" on a finished create, "Run again" on a failed or interrupted job,
  and a dismiss; its collapsed state is a per-job `localStorage` convenience.
  Collapsed, a finished job's one line is led by how it ended (Done / Failed /
  Interrupted), which is all there is to say when its detail sits on a step.
  The step whose detail only repeats the interrupted line shows none, a step's
  detail wraps anywhere rather than past the edge, and both one toast's body
  and the stack of them scroll instead of growing off the screen.
- **`JobModalHost` (`App.tsx`) owns every job modal**, rather than the control
  that started the job. A delete removes the worktree its own page is built
  from: a modal mounted on that page would be unmounted exactly when it had
  the delete's report to show. So `DeleteWorktreeButton` is only the
  confirmation form — `onStarted` hands the started job to `openJobModal` and
  closes it — and the host shows the rest, invalidating `["tasks"]` and
  navigating to `/` when the route being viewed is the deleted worktree's own
  page. The host renders from the job as it was at open time and closes only
  on `closeJobModal`, so the server's expiry and another tab's dismissal
  cannot take it away mid-read; a kind it has no branch for opens nothing.
  That snapshot also goes to the modal as `initialJob` and seeds `lastSeen`,
  because the start response and the job's first stream event race: without it
  a modal opened straight from a start would have nothing to show until the
  stream caught up. `NewWorktreeModal` is also opened from `HomePage`, whose
  mount point does not go away, so create needs no hand-off.
- The two modals share `useModalJob` (follow one job from the store, keep the
  last one seen once the server dismisses it, attach for toast suppression,
  and the answer / retry / dismiss calls) and render steps with `JobStepper`.
  Once a job exists the modal is only a view of it; closing it stops nothing.
  Two states it reports beyond the job's own: `unknown`, a modal opened on a
  job id this tab has never seen, which says "This job is no longer running."
  with a Close button rather than falling back to a confirmation form for a
  worktree it has no name for; and `gone`, a job that was running when the tab
  last heard of it and has since left the store. Over plain HTTP a hidden tab
  gives up its stream (see "Background streams"), so a job can run to its end
  and expire unseen; an unfinished job cannot leave the store any other way,
  so its absence means it is over. The modal then keeps the steps it has, with
  no spinner on any of them (`JobStepper`'s `quiet`), says "This finished while
  this tab was away." and offers Close. `sawLive` is what distinguishes that
  from the gap between the start response and the first stream event, where
  there is legitimately no job in the store yet. A "no" that ends the job
  (declining the branch reuse or the directory force) goes through `endJob`
  rather than `act`: the server dismisses the job on that answer, so it
  leaving the store is expected and never reads as `gone`.
- **Lib** (`ui/src/lib/`): `resourceSummary.ts` (builds the "2 PRs, 3 Jira
  issues · 2 related resources" summary string from `primary_by_type` +
  `related_count`), `worktreeSort.ts` + `worktreeSortPref.ts` (see "Worktree
  list sorting" below), `relativeTime.ts`, `resourceKey.ts` (see
  `useSelectedResource` above), `taskSections.ts` + `taskListPrefs.ts` (task
  list logic and the one stored task-list pref; NOT `taskList.ts`, which
  toggles Markdown checkboxes in notes).
- **Routing**: `wouter`. `App.tsx` defines `/` → `HomePage`, `/worktree/:path*`
  → `WorktreeDetailPage`. The `:path*` wildcard param comes back from
  `useRoute` under the **typed key `"path*"`** (not `"path"` — a real wouter
  3.10 quirk discovered during the build), i.e. `params?.["path*"]`. Worktree
  paths contain slashes, so the link is built with a single
  `encodeURIComponent(path)` (see `WorktreeList.tsx`) and decoded with a
  single `decodeURIComponent(rawPath)` on the detail page — do not
  double-encode/decode. `useSelectedResource` (above) manages the separate
  `?resource=` query param on top of this route via `wouter`'s
  `useLocation` and our `useRawSearch` (`hooks/useRawSearch.ts`). Never read
  the query with `useSearch` from `"wouter"`: wouter 3.10 runs `decodeURI`
  over it, so `URLSearchParams` decodes a second time and any value holding a
  literal percent-escape comes back wrong. `useRawSearch` reads
  `location.search` untouched, through the same history subscription.

### Worktree list sorting

The home page's worktree list is sorted client-side. The server returns
`/api/worktrees` in registry order (`ORDER BY repo, path`) and nothing about
the sort choice reaches it.

- **Modes** (`lib/worktreeSort.ts`): cmux order, Latest activity, Created,
  Name, Unread first. Created and Name each have their own
  ascending/descending toggle (`hasDirection`), remembered separately so
  switching between them never flips the other. Every mode breaks
  ties by Name, and missing or unparseable values (`latest_event_ts: ""`, a
  legacy non-RFC3339 `created_at`) sort last in either direction.
- **cmux order** uses `index` on each `/api/cmux` workspace: its position in
  `cmux workspace list`, which is the sidebar order. It is deliberately not the
  ref number, since refs stop following the sidebar once workspaces are moved.
  A worktree with several workspaces takes its earliest. The query refetches
  every 15s, so the list follows drags in cmux.
- **Created** uses `created_at` on the worktree summary, the registry value
  verbatim.
- **Persistence** (`lib/worktreeSortPref.ts`): `localStorage`, per browser,
  keys `worktree.home.sort.mode`, `worktree.home.sort.createdDir` and
  `worktree.home.sort.nameDir`.
  `useWorktreeSort` listens for `storage` events, so a change in one tab
  re-sorts the browser's other open tabs immediately.
- **Default** (`resolveSortMode`): cmux order when cmux is reachable,
  otherwise Latest activity. A saved "cmux" shows Latest activity while cmux
  is unreachable, without overwriting what was saved. While the cmux query is
  still pending and the answer matters, the mode is `null`: the list stays in
  server order and the picker is not rendered, which avoids a visible re-sort
  on load.
- **Tests under Node 25**: Node's own experimental `localStorage` global
  shadows jsdom's with a method-less object; `ui/src/test-setup.ts` puts
  jsdom's real Storage back.

### Responsive resource selection

Resource *selection* is a `WorktreeDetailPage` concern only — it happens by
clicking a `ResourceCard` in `ResourceList`. A `FocusResourceLine` in a
`WorktreeCard` is plain content, not a link and not a selection affordance:
the card is one click target (the worktree), and there is no way to select a
resource from the home page. Selecting a resource and viewing
it at different widths are two independent concerns, deliberately kept that
way:

- **`WorktreeCard`** (`components/WorktreeCard.tsx`) is the resource-summary
  card for one worktree — branch name, resource-count summary, and (via the
  `focus_resources` field on `worktreeSummary`, see above) the FIRST focus
  resource in full — its type line, status icon and title. Everything else
  collapses into `CollapsedResourceRow` lines beneath it: `+ N more focuses`
  for the remaining focus resources, then `+ N related` for
  `related_resources`. Each row is a count plus one brand icon PER resource,
  in the canonical type order (`byTypeOrder`, `lib/resourceSummary.ts`),
  every icon previewing its own resource on hover through the same
  `ResourceHoverCard` the task list's link chips use — so running the mouse
  along a row reads out what the worktree follows without opening it. One
  resource in full is a deliberate ceiling: the home page is a list that has
  to stay scannable, and a worktree focusing four resources would otherwise
  own four blocks of it. An icon whose resource has unread activity is
  washed and ringed blue, and says "unread" in its accessible name: the
  card's badge and edge are worktree-wide aggregates, so the icons are the
  only thing on the card that says WHICH resource the unread activity is
  on (the full resource lines they replaced carried an `UnreadDot`). A
  response cached before `related_resources` existed still gets the
  related line, from `related_count`, with no icons.
  The card is rendered by `HomePage` inside `WorktreeList` (`clickable` —
  the whole card navigates to the worktree detail page, and nothing inside
  it competes for the click); `WorktreeDetailPage` has its own
  `WorktreeDetailCard` instead.

  Because only the listed resource's fields can be highlighted, the card's
  search `suppressVia` check applies to that ONE resource: a match on a
  collapsed resource keeps its `MatchWhy` line, which is then the only
  visible explanation of the hit.
  Under the Repo/Branch line it adds "Listening on 4091, 9000" (`ListeningPorts`,
  ports outside the reserved range in red) when the stream's listeners snapshot
  (`useListeners`) is enabled and the worktree has ports; hidden otherwise.
- **`useSelectedResource()`** (above) owns *what* is selected, independent
  of viewport.
- **`useIsWide()`** (above) owns *how wide* the viewport is, independent of
  selection.
- **`useIsTall()`** (720px+) decides, with `useIsWide()`, whether the page
  pins its cards (`pinCards`): the details card on Notes (atop the
  resource column; off Notes it sits under the header and always scrolls
  away, since Code and cmux can make it very tall) and a selected PR/Jira resource's tab bar
  (`ResourceDetailPane`'s `stickyTop`), and the worktree's Activity
  header with its filters, so the activity or linked resources scroll
  beneath them. The home page's wide columns each scroll on their own
  (exactly viewport-high, so the page itself does not), with their headers
  pinned on the same condition. All of these use `lib/stickyList.ts`'s
  `pinnedStyle`. The task panel is never inside these pinned blocks: it
  sits above them and scrolls away; see "Task lists in the UI".
  Off the Notes tab the details card sits above the Grid, and the resource
  list column hands a DOWNWARD WHEEL to the page until that card has
  scrolled under the header, so both columns scroll in the same order:
  page to the pinned rest position, then the column. `useScrolledPast`
  (an `IntersectionObserver` on the card, never a scroll or wheel
  listener) answers "has it gone", and `listScrollerStyle` turns that into
  the scroller's `overflow-y`: `hidden`, which is not user-scrollable, so
  the wheel falls through to the page, but still scrollable
  programmatically and across the flip. On Notes the card is inside the
  column already and the list scrolls at once.
  Whether that inset is reachable at all is geometry no jsdom test can
  assert, so it is checked in a browser by
  `ui/probes/detail-page-geometry.html`; see `ui/probes/README.md`.
  Tooltips are portalled to `<body>` at Mantine's popover z-index, which
  put one left open over the pinned blocks as its anchor scrolled under
  them; the theme's Tooltip zIndex is instead `var(--tooltip-z-index)`,
  which `useTooltipLayer` sets from what the pointer/focus is on: inside a
  `data-tooltip-layer="content"` area (the scrolling columns), just under
  the pinned blocks while one of that area's `"pinned"` blocks is **stuck**,
  and level with them (app - 1, so the later-in-the-DOM tooltip paints over
  them, still under the page header) while none is; the usual value inside
  a nearer `"pinned"` one or anywhere else (header, modals, menus). Without
  the stuck check, the first rows' tooltips — which open upwards over a
  header sitting at its natural place, scrolled to the top — could never be
  seen. "Stuck" is measured in the hook (`isStuck`), not observed: the
  pinned block's next laid-out sibling has moved up beneath its bottom
  edge, which holds whichever element scrolls (a home column, the window)
  and whatever `top` it pins at, with no sentinel or per-call-site markup.
  It is re-checked on every scroll (a capture listener on `window`, which
  sees inner scrollers too), so a tooltip left open changes layer as its
  header sticks or unsticks. A pinned header's next sibling must therefore
  start at or below its bottom in natural layout (the sites use gap 0 below
  a pinned header, with its own padding as the space). The worktree page's resource list
  column cannot work that way: being sticky, it is a stacking context of its
  own (its `zIndex` keeps a dragged card over the activity column's
  controls), so no z-index on a `<body>` tooltip lands between its list cards
  and its pinned notes card. Instead the column holds a tooltip target
  layered between the two, outside its inner scroller so tooltips are not
  clipped, and a nested `MantineThemeProvider` points the list's tooltips
  (only — not the notes card's) at it, sized `max-content` since the column
  is too narrow a containing block for wrapping text. On a phone or a short window they scroll
  away and only the title row stays pinned. Tests set the height with
  `setViewport(mode, { tall })`; it follows the width by default.
- **Theme component defaults** (`ui/src/theme.ts`, tested in `theme.test.tsx`).
  Besides the Tooltip rules above, a non-searchable `Select` gets
  `caretColor: transparent` on its input, theme-wide: it is a text input
  underneath, and a blinking caret in what behaves as a button looks broken.
  It sets no `cursor`: Mantine already shows the pointer through
  `data-pointer`, and an inline cursor would override Mantine's
  `not-allowed` on a disabled Select. A searchable one is unchanged. The rule reads the
  `pointer` prop (falling back to `!searchable`) because the input's styles
  are resolved with the props Select hands to its InputBase, which no longer
  include `searchable`. jsdom drops `caret-color` from computed styles, so
  the test reads the inline `style`.
- **`WorktreeDetailPage`** combines the two: wide renders `ResourceList`
  (sticky) and a right-hand pane side by side in a `Grid`. With nothing
  selected the split is 6/6 and the right pane is the worktree's unified
  Activity feed, narrowed by the page's Filters dropdown (see "Filters"),
  which also narrows the resource list beside it. Selecting a resource narrows the split to 4/8 and
  swaps the feed for `ResourceDetailPane`, keeping the list visible (only
  the spans change, so it stays mounted) and highlighting the selected card. Narrow with
  nothing selected shows a Resources/Activity tab bar (like the home page's
  Worktrees/Activity tabs); selecting a resource replaces it with a
  full-width `ResourceDetailPane` (a "drilldown"), with a back control that
  clears the selection. The active tab is page state, so backing out of a
  drilldown returns to the tab you left. Because both branches read the same
  `useSelectedResource()` state, resizing the window mid-selection changes
  *only* which of these two layouts is shown — the selection itself is
  untouched. `HomePage`'s narrow Worktrees/Timeline tab split (above) is the
  same `useIsWide()` pattern one level up, for the page as a whole rather
  than a single resource.
- **`ResourceDetailPane`** (`components/ResourceDetailPane.tsx`) is the
  pane rendered for a selected resource: a fuller `ResourceCard` (`variant="detail"`)
  above an `Activity` timeline filtered to just that resource (via
  `useWorktreeTimeline(path, { type, id })`, above), plus an optional
  `onBack` control shown only when the pane is a narrow-viewport drilldown.
  It is **deliberately a swappable slot**: a later Slack phase (see
  `docs/superpowers/specs/2026-08-21-worktree-ui-resource-selection-design.md`)
  will add a `resource.type === "slack"` branch here that renders the Slack
  thread view in place of the filtered timeline, while the surrounding
  responsive shell, selection state, and back control stay exactly as they
  are today — this component exists specifically so that branch has a
  single, already-wired place to land.

### Testing note: narrow-by-default and `setViewport`

`ui/src/test-setup.ts` installs a guarded global `matchMedia` stub
(`if (typeof window.matchMedia !== "function")`) that reports
`matches: false` for every query, so **every test renders the narrow layout
by default** unless it opts into wide. Wide-layout tests call
`setViewport("wide")` from `ui/src/testing/viewport.ts` (`setViewport("narrow")`
is also available, for explicitness) before rendering; `setViewport`
overwrites `window.matchMedia` directly rather than going through the
guard, so it works regardless of stub order. Because `test-setup.ts` runs
before every test file (it's wired as Vitest's `setupFiles`) and its stub is
guarded, the ~16 individual test files that each carried their own local
`matchMedia` stub (written before the global one existed) still have that
code, but it is now dead — the guard sees a real `matchMedia` already
installed and skips re-stubbing. Those per-file stubs are byte-identical in
behavior to the global one, so this changes nothing observable; they simply
weren't removed. If you touch one of those files, feel free to delete its
local stub, but leaving it is harmless.

## Recents strip (`ui/src/components/recents/`, `lib/recents.ts`)

A row of recently-visited worktrees above the page. **Entirely page-side:
no routes, no DTOs, no Go.** The point is that navigation becomes routing —
a worktree's place in the strip is its own and is never repurposed, so
clicking Home focuses the Home entry rather than navigating the current
entry to home. Design spec:
`docs/superpowers/specs/2026-12-10-recents-strip-design.md`, which records
which decisions were the user's and what each cost.

- **Two stores, one list** (`lib/recents.ts`, the `sessionFlag.ts` shape:
  module-level state plus `useSyncExternalStore`, so every consumer sees one
  source of truth). Recency is `Array<{path, visitedAt}>` in
  **sessionStorage** (`worktree.recents`) — per window, and a cmux pane
  restore is a brand-new JS context that wipes it, which is correct, because
  recency *is* the window's. Pins are a `string[]` in **localStorage**
  (`worktree.recentPins`) — global and durable, because a pin is a
  preference. `readRecents` merges them: a pinned path this window never
  visited appears at `visitedAt: 0`. A `storage` listener on the pins key
  notifies the store, so pinning in one window updates another.
- **Cap and eviction:** `RECENTS_CAP = 9` entries, **pins included** — what
  the cap is for is the strip's width, and a pin is exactly as wide as a
  visit, so pins sort ahead but take a place like anything else and leave
  that much less room for recency. Nine, so every tab has a number key
  (`HOTKEY_ENTRIES`). Eviction takes the least-recently-visited **unpinned**
  entry and never the path just visited; because every arrival records a
  visit, the active entry is always the newest and so is never the victim.
  Pinned entries are never evicted, so a strip full of pins has no room for
  recency rather than quietly unpinning something. **One case runs a single
  entry over the cap**: with nine pins, the worktree being visited still gets
  a tenth tab, since nothing may evict the page you are looking at and nothing
  may unpin a pin. It stays at ten — the next arrival evicts that tab, the
  only unpinned one. Pinning that tenth tab is then a tenth pin: the cap
  governs what grows on its own, never an explicit pin, and pins are global
  and durable, so a window also inherits however many were pinned elsewhere.
  Those extra tabs are reachable by mouse, with no number.
- **Routing observes the location** (`hooks/useRecentsRouter.ts`, mounted in
  `App.tsx` as `RecentsRouterHook` inside the Router, the same "a hook needs
  the Router" pattern as `MacNavigateHook`). It reads the location and calls
  `visitRecent` for a non-null `worktreeAt(location)` that differs from the
  last recorded one. It deliberately does **not** wrap `navigate`: wrapping
  would miss `browserNotify.ts`'s module-level `navigate`, WebKit
  back/forward, ⌘[, trackpad swipe, the mac steer's `noHook` →
  `window.load` fallback, deep links and reloads. Mounting counts as a
  visit, since a deep link and a steer fallback both arrive as a fresh
  document. Everything that lands on a worktree records a visit — a click, a
  cmux-driven switch while following, a steer, a notification click.
- **An entry is a worktree path, not a location.** Clicking one lands on the
  bare worktree page; no resource, task or diff is remembered. That is what
  lets entries unmount, which is why there is no hidden-pages machinery —
  and why the seven call sites that navigate with a payload needed no
  changes.
- **Wide viewports only** (`useIsWide`, the app's single responsive
  predicate): narrow, `RecentsStrip` renders `null` and publishes
  `{shown: false, height: 0}` whatever the entries say, so the logo and the
  back link go back to `HomeHeader` and `WorktreeDetailPage`'s own header —
  the same fallback the hide rule below already uses, and the reason this
  needed no page-side change. A phone has no room for a row of tabs: they
  crowd out the heading and have to be scrolled sideways, and nothing that
  pays for the strip's height there (number keys, drag to reorder, hovering a
  tab) is within reach.
- **The hide rule** (`holdsPlace`): fewer than two worktree entries and
  `RecentsStrip` renders `null`, giving the back-home affordance back to
  `WorktreeDetailPage`'s header — unless one of them is **pinned**, which
  holds the strip up on its own, so clearing recents down to a single pin
  leaves that tab (and its pin) in reach. An entry whose worktree is no longer
  in `useWorktrees()` is skipped and does not count toward the two or as the
  pin — the store
  keeps the pin, so the entry returns if the worktree does. While that query
  is still pending the strip holds its place from this window's **visits**
  (`visitedAt > 0`), not its pins: a pin outlives its worktree, so counting
  pins would flash a strip on every cold load for ever.
- **Height, to the page** (`lib/recentsStrip.ts`): the strip measures itself
  and publishes `{shown, height}`; `WorktreeDetailPage` adds that height
  into the `headerHeight` it already measures, and `HomePage` subtracts it
  from the column height that keeps the wide home page exactly one viewport
  tall. Both sides use `useLayoutEffect`, so the first painted frame is
  already correct — with a passive effect the page rendered its own
  back-logo beside the strip's for one frame. `shown` is published rather
  than derived from `height > 0`, so the back link never waits on a
  measurement. The hide rule flips mid-session, so this measurement has to
  be live: it feeds the resource list's sticky offset, the pinned cards,
  `ResourceDetailPane`'s insets, the Slack view's scroll insets and
  `DiffView`'s height.
- **Layering:** the strip is sticky at `calc(var(--mantine-z-index-app) + 1)`
  — above the page headers (`app`) and `stickyList` (`app - 1`), below
  modals (200), tooltips and popovers (300) and the follower prompts.
  Primary navigation must not be scrolled over: the narrow home page scrolls
  by design, and at the page-chrome layer its own opaque header climbed over
  the strip. For the same reason `HomeHeader` makes a stacking context only
  when wide — narrow, nothing passes under it, and the context would trap
  the inline search dropdown at that layer, under the strip.
- **The entries' label** is the shared `CmuxWorkspaceTitles` with
  `overflow="truncate"` and `max={1}`, so a strip entry and the detail
  header's own heading stay one renderer; outside cmux it renders nothing
  and the entry falls back to the worktree name. Unread counts come from the
  existing `/api/worktrees` totals through `lib/unreadBadge.ts`. Dragging to
  reorder uses `@dnd-kit` as `ResourceList` and `TaskList` do, and calls
  `reorderRecents`; Home sits outside the sortable context.
- **Clicking a tab does not move that tab.** New entries arrive at the left
  and arriving any other way — a cmux switch, a notification, a link —
  promotes to the left, because that is the strip reporting where you were
  taken. A click in the bar instead holds the entry's place: a tab that slides
  out from under the pointer you just clicked is jarring. `RecentEntry`'s link
  calls `markStripNavigation(path)`, which the next visit to that same path
  consumes (a click on the active tab navigates nowhere, so the mark expires
  rather than waiting). Recency still updates, so a tab you keep clicking is
  not the first evicted — only its place is held, which is why the store
  keeps order in the array and recency in `visitedAt`.
- **Closing the active entry navigates** to the neighbour after it, then the
  one before, then Home — the index comes from the rendered list, so the
  neighbour is always a real, existing worktree, and it is marked as a strip
  navigation too, so it does not jump left either. **Clearing** drops unpinned
  entries only; pins are global, so clearing one window's recents does not
  unpin everywhere.
- **Keyboard** (`hooks/useRecentsHotkeys.ts`): **Cmd+1 … Cmd+9**
  (`HOTKEY_ENTRIES`) focus the first nine entries in display order (pins
  first, as shown), and **Ctrl+Tab** rotates forward through them,
  **Ctrl+Shift+Tab** back, wrapping at both ends. Nine is `RECENTS_CAP`, so
  under it every tab has a key; the cases that run past it (see "Cap and
  eviction") leave the keys behind and the mouse takes over — deliberately
  *not* a browser's "Cmd+9 is the last tab", since here the numbers are shown
  on the tabs themselves while Cmd is held, and one that meant somewhere else
  entirely would be a lie on screen. Ctrl+Tab off a worktree page opens the first
  entry, and backwards the last. Ctrl is accepted for the digits as well as
  Cmd; Shift is refused there (Cmd+Shift+1 is a screenshot) and required for
  the backward rotation. `hotkeyTarget` is the pure mapping and is tested on
  its own. The listener is registered **only while the strip shows**, so the
  keys reach exactly the tabs on screen, and once per enablement rather than
  per render — the entries come from a ref, so a drag or an unread badge does
  not churn a document listener. Unlike the page's letter keys these work
  **while typing** (a modifier cannot be meant as text) but stand aside for an
  open modal, menu or listbox, which owns the keyboard: navigating out from
  under a modal would leave it floating over a different page. A key naming
  the active tab is spent without navigating, since that would be a reload.
  Going there counts as a navigation *from inside the bar*, so the tab holds
  its place exactly as a click does.

  While **Cmd is held** (`hooks/useCmdHeld.ts`, watched once in the strip, not
  per entry) each of those nine entries shows its `⌘1` … `⌘9` **in place of
  its pin and close buttons**, in the same `ENTRY_ACTIONS_WIDTH` slot (36px,
  exactly two `size="xs"` ActionIcons). The slot is fixed on both branches so
  no entry changes width and no tab moves as the key goes down — the strip
  already scrolls sideways on a narrow window, so it must not grow. A pinned
  entry's always-visible pin goes with the buttons for that moment, and the
  tenth entry onwards keeps its buttons, there being no number to promise. The
  hint is `aria-hidden`: the link's accessible name is its worktree, and a
  number after it says nothing about where it goes. `useCmdHeld` reads
  `metaKey` off every key event rather than tracking the Meta key, so a Cmd
  held through other keystrokes still counts, and ends on blur or a hidden
  document as well — Cmd+Tab away delivers no keyup, which would otherwise
  strand the hints on screen.

  **A browser keeps Cmd+1 and Ctrl+Tab for
  its own tabs and a page cannot take them back**, so in a browser tab these
  are the mac app's keys in practice; nothing in `AppMenu.swift` claims them,
  so the app's web view sees them.
- **The Esc hint travels with the back-home link** (`lib/homeEscHint.ts`, the
  opposite direction to the chrome store). Esc on a worktree page does
  whatever is nearest to hand — close the diff, return the card to Notes,
  clear the search, deselect — and only leaves last, so the hint sits beside
  whichever control is next. When leaving is next that control is the strip's
  Home entry, in another component entirely: the page publishes, the strip
  renders it. A hint left floating in the header where the link used to be
  points at nothing.
- **Feedback on press:** switching tabs unmounts the page and the next one
  fetches, so `.recent-entry:active` paints a pressed state immediately —
  without it the click feels lost and gets repeated. The buttons appear on
  hover so the names get that width at rest, keeping their space so nothing
  shifts, and `:focus-within` brings them back for the keyboard.

## Focus vs primary (UI wording note)

The API and DB use the word **`primary`** (`resourceDTO.primary`,
`worktreeSummary.primary_count`/`primary_by_type`) for "resources central to
this worktree" as opposed to `related` (secondary/linked resources). The
**user-facing UI wording is "Focus"**, not "primary" — `ResourceList.tsx`
renders a "Focus" section for `items.filter(r => r.primary)`. This was a
deliberate rename at the UI layer only. **Do not "fix" the API/DB to say
"focus"** — the backend vocabulary (`primary`/`Related`) is intentional and
stable; only the presentation layer says "Focus."

## Rich resource cards

`ResourceCard.tsx` renders resource cards enriched from the watcher's cached
`resource_state` (`StateJSON`), via the `resourceDTO` enrichment fields
described above:
- **PR cards**: title, state (open/closed/merged, color-coded), review
  decision (approved/changes requested/review required), CI status, "new
  commits since review" badge, author, relative "updated" time.
- **Jira cards**: summary (shown as title), status, priority, issue type,
  labels, assignee, relative "updated" time. Priority is Jira's own icon
  (`JiraPriorityIcon`, name in a tooltip), placed by the shared
  `ResourceTypeLine` right after the issue key — so the home page's worktree
  cards and the activity feed's resource chips show it too. It falls back to
  a text badge when no `priority_icon_url` is cached yet or the icon fails to
  load.
- **Degraded ("minimal") card**: if `isEnriched(r)` is false (no enrichment
  fields present — the resource was never polled), the card falls back to a
  bare type badge + linked id (`MinimalRow`).
- **Slack cards** (`SlackCardBody`, Phase 4): channel name, author, and
  "started"/"active" relative timestamps (`created_ts`/`updated_ts`) sourced
  from the cached `resource_state` written by the `watcher/slack.Poll` poller
  in `pollAll` (see "Polling model" above) — `title`, `channel_name`, and
  `author` come from `m["title"]`/`m["channel_name"]`/`m["author"]` in that
  cached state JSON (`enrichResourceDTO`, `internal/webui/resources_api.go`).
  Unlike PR/Jira cards, Slack cards render even when not yet enriched — the
  card label falls back through `custom_name || title || id`
  (`ResourceCard.tsx`), so a never-polled thread still shows something
  useful (its custom name or raw resource id) rather than degrading to
  `MinimalRow`.

PR **author** and Jira **reporter** caching were added to the watcher library
in **v0.2.5** (`buildPRStateJSON`/`buildJiraStateJSON` in `~/git/watcher`).
Author is shown on PR cards; **reporter is cached but intentionally not
displayed** in the UI (a deliberate product decision, not an oversight — if
you want to show it later, it's already in the cached state JSON).

## Filters

Each page (home, worktree detail) owns one `usePageFilters` state
(`hooks/usePageFilters.ts`): the resource type (`type`, single-select, null =
all), the resource subfilters (`sub`), the event categories (`cats`), Humans
only, My activity only and, on the home page only, Include archived. Changing the type clears
`sub` and `cats`, so a stale PR state never narrows a Jira selection. Unreads
only is separate (`useUnreadOnly`) and is not counted in the dropdown's "+N".
`FiltersMenu` edits the state; `FiltersBar` carries the dropdown, Unreads only
and the clear link in the page header (`components/filters/`). The dropdown's
three sections are headed by what they narrow, which is the scope rule:

| Section | Controls | Narrows |
|---|---|---|
| Worktrees, activity and resources | `ResourceTypeFilter` over `pr`/`jira`/`slack` and each type's resource subfilters (`SubFilters`) | worktree cards (home), the activity feed, resource lists |
| Activity | `ResourceTypeFilter` over `task`, the event categories (`EventTypeFilter`), Humans only, My activity only and (home page only) Include archived | the activity feed |
| Resources | `ResourceTypeFilter` over `mine` and `link` | resource lists |

`ResourceTypeFilter` is one component rendered in the activity list, in the
dropdown (three times, each over a disjoint subset of the values), in the
Resources tab and in the Watcher logs modal's log tab (`watcherlog/LogTab.tsx`). Which panes a type value reaches is `scopeOf` (`lib/pageFilters.ts`):
`pr`, `jira`, `slack` and no type reach cards, feed and resource lists; `task`
the feed only; `mine` and `link` the resource lists only. Humans only, My
activity only and Include archived also sit in the activity tab bar.

**Subfilters narrow the feed by resource.** A subfilter (PR state, CI
failing, Jira status, Slack channel, "My PRs"/"My issues") is a property of a
resource, which an event does not carry. `matchingKeys` (`usePageFilters.ts`)
applies `matchesSubFilter` to the page's resources and returns the matching
`type:id` keys, sorted so click order is one query-cache entry. They are sent
as `resources=` on `/api/timeline` and `/api/worktree-timeline`, an
exact-match key filter on `watcher_event_resources` (task events are kept only
when the keys include `task:` ones, and then only for those tasks; `taskKeysSelected`, `narrowTaskIDs`).
`matchingKeys` has three results that callers must tell apart, and takes the
resources query's failed flag as a required argument:

- `null`: no key filter applies (no subfilter on, or the type does not reach
  the feed). Fetch unfiltered.
- `undefined`: a filter applies but the resources have not loaded. The feed is
  held (not fetched, reported loading), because fetching unfiltered would show
  rows the filter excludes.
- `string[]`: the keys. `[]` means nothing matched and shows an empty feed; it
  is never sent, since an empty `resources=` is an absent one to the server.

A resources query that failed falls through to `null` rather than `undefined`:
it will not load, so holding would be a permanent spinner. Unreads only and
search stay server-side on the feed; the keys count only the type and
subfilters.

## Home page Resources tab

The home page's right column is tabbed **Activity | Resources** when wide.
As on the worktree page's resource tabs, the active tab's controls sit at
the tab bar's far end: Mark all read for Activity (refresh and the watcher
logs are in the page header; see "Header actions"); the sort picker and count
(`ResourcesTabControls`) for Resources. The bar rides inside each tab's
pinned header. Narrow, the page's tabs are **Worktrees | Activity |
Resources** and those controls stay at the top of their panels instead —
the tab bar has no room. The Resources sort/filter state lives in
`useResourcesView`, owned by the page so the bar and the panel share it.

`GET /api/all-resources` (`all_resources_api.go`) returns every resource
followed by any registered worktree, once each: the usual enriched
`resourceDTO` plus `worktrees` (registry order — a row click goes to the only
one, or opens `ChooseWorktreeModal` to pick among several) and `mine`. `primary` is true when any
follower has it in focus. `mine` is a PR whose `author_id` or a Jira issue
whose `assignee_id`/`reporter_id` matches `self_identity`; those IDs and
`created_at` come from the cached state as of **watcher v0.15.0**, are held
in unexported `resourceDTO` fields, and are never sent. Resources polled
before that release lack them until their next poll.

Frontend: `ResourcesPanel` (controls) + `AllResourceRow` (the list card's
body via the exported `ResourceCardBody`, the worktrees line, and the
open-or-switch / copy-link group; the row itself is the click target, with
the event rows' hover tint via `data-resource-row`). An Activity event whose
resource several worktrees follow opens the same `ChooseWorktreeModal`, as
does picking such an event or resource from the search dropdown.

### Cross-hover

Hovering an item lights its partners elsewhere on the page with the same
hover style (`data-cross-hover`, styled in `styles/cards.css`): a worktree
card ↔ the events and Resources rows of resources it follows, and on a
worktree page a resource card ↔ its events in the unified feed. Task rows
take part too: a task ↔ the resources it links, the worktrees it belongs to
(linked directly, or following a linked resource: its links' `worktree` /
`worktrees` plus `implicit_worktrees`) and its own task events (resource
type `task`); `TaskRow` builds that item once per task
(`taskCrossHoverItem`), and a lit task row shows its hover (the row tint,
grip and empty priority mark, `styles/theme.css`). Pairs are one hop and
never same-kind: a task lights its resources, not their events or other
tasks. The pairing rule is pure in `lib/crossHover.ts`; `CrossHoverProvider` (home and worktree
pages) holds a small external store, and `useCrossHover` subscribes each row
to its own lit/unlit answer so a hover re-renders only the rows that flip.
Only rows that navigate take part: an event row that opens its details, the
search dropdown's rows, and the inert detail-page cards have no partner. Mouse pointers only (a touch tap's emulated hover never ends);
keyboard focus counts too, but only `:focus-visible` focus, so the focus a
click or a closing modal leaves behind lights nothing. `ResourceList` and
`TaskList` pause it while a card or row is dragged (`useSuspendCrossHover`). Sorting and filtering are pure,
in `lib/resourceListFilter.ts`: sort by last updated, created, status (one
ramp across types — blocked, in progress/open, review, testing, not started,
done/merged, closed, then unstatused threads and links), unread first, or
name. The type toggles are all-or-one, led by "My Stuff" (`MINE_TYPE`: PRs
and Jira issues with `mine`, no subfilters); a type opens its subfilters (PR state,
PR conditions such as CI failing or changes requested, "My PRs"; Jira
statuses present in the data and "My issues"; Slack channels). Values within
a group are ORed, groups ANDed. The global unread-only toggle narrows the
list too. The query key is `["resources", "__all__"]` so every existing
`["resources"]` invalidation refreshes it.

## Search

Search is a **filter, not a page**. There is no `/search` route: the query
live-filters the page you are on. On the home page it narrows the worktree
list, the Activity feed and the Resources tab together (ANDed with the source,
event type, unread-only and archived filters). On a worktree page it narrows
that worktree's resources, its activity and a selected resource's feed, and
never reaches outside the worktree. The query lives in the URL as `?q=`
(history replace while typing, so Back and reload keep it).

### Matching rules

Case-insensitive; whitespace splits the query into terms; **every term** must
match somewhere on the item (different terms may match different fields).
No phrases or operators. An all-whitespace query is no query.

| Item | Fields (priority order for the "why" line) |
|---|---|
| Worktree | branch, repo, worktree name (last path segment), cmux workspace name(s), notes (`notes_search`), then any of its resources' fields (shown as `via <key>`) |
| Resource | key/ID, title, custom name, custom description, assignee, author, reporter, status, labels, link description |
| Event | title, body, author, then its resource's ID, custom name, cached title (`via <key>`) |

Worktrees do not match through events, and resources do not either.
Worktrees matching through their resources is the single switch
`MATCH_WORKTREES_VIA_RESOURCES` in `ui/src/lib/search.ts`.

### Backend (`internal/webui/search.go`)

- `parseSearchTerms` mirrors the frontend's `parseQuery`. `likeContains`
  escapes `%`, `_` and `\` and wraps in `%...%` (queries use `ESCAPE`).
  SQLite `LIKE` folds case for ASCII only, accepted for v1.
- `GET /api/timeline` (`handleGlobalTimeline`): `searchSQL(terms)` appends one
  OR group per term, ANDed. Event title, body, author and the resource id are
  direct `LIKE`s; only the two resource-side checks are `EXISTS` subqueries
  (`watcher_resource_meta.custom_name`, and the cached title plus Jira summary
  as ONE combined `LIKE` guarded by `CASE WHEN json_valid(rs.state_json)`), so
  `searchArgsPerTerm` is 6. EXISTS rather than joins keeps the existing dedup
  and pagination unchanged.
- `GET /api/worktree-timeline` (`handleWorktreeTimeline`): filtered in Go with
  `matchEvent` after enrichment (so cached titles and custom names are
  available) and **before** `limit`, so a page is full of matches.
- `TimelineEvent.match` (`{field, snippet}`): highest-priority field
  containing ANY term, with a ~60 rune `snippet` cut at word boundaries
  (`…`, U+2026, marks cuts). Computed in Go; absent without `q`. Cut from the
  raw body, so for a GitHub comment or a Slack message (markup and all)
  `EventRow` cuts it again from the body's plain text with `lib/search.ts`'s
  `snippet` (first term found wins). A hit only in a Slack link's URL is cut
  from the text with that URL written in place of its label
  (`slackMessageToPlain`'s `revealTerms`); any other hit only in markup shows
  the plain text. Matching itself still sees the markup.
- `worktreeSummary.notes_search` (via `notes.AllNonBlank`) carries note text
  even when "Show notes on home page" is off; `resourceDTO.reporter` exposes
  the cached Jira reporter name.
- No index. If the first page measures slower than 150 ms on real data a
  follow-up can add FTS5 in worktree's own schema.

### CLI

`worktree search <terms…>` (`cmd/search.go`) calls `Server.Search`
(`search_api.go`); the handlers and the CLI share it. Events go through
`Timeline` with the same `q` the feed uses (`searchSQL` and its `match`);
worktrees, resources and tasks are matched in Go with `matchWorktree`,
`matchResource` and `matchTask` (`search_match.go`), so the fields and
priority order above are the CLI's too. `--archived` adds
`ArchivedResources`, archived events and archived tasks, and is refused with
`--worktree`. Hits carry `field`/`snippet` (and `via_key`/`via_field`) but
never an event body.

One deliberate divergence from the UI: `--source` narrows a worktree's
via-resources in both, but the UI also drops a worktree card that follows
nothing of the selected sources. The CLI keeps it, so `worktree search
--source slack <term>` can return a worktree matched only on its branch, repo,
name or notes.

The Go matchers and `ui/src/lib/search.ts` must agree. Both read one fixture,
`ui/src/lib/testdata/search-parity.json`, from `TestSearchParityFixture`
(`search_match_test.go`) and `searchParity.test.ts`. A new matching rule goes
in that fixture first.

`worktree slack thread` reads a cached thread through `Server.SlackThread`
(summary) and `Server.SlackThreadMessages` (`slack_thread_read.go`), never
Slack. The default output is the summary only, on purpose: the agent skill has
the agent read messages only when the user asks.

### Frontend map

- `lib/search.ts` (pure): `parseQuery`, `matchWorktree`, `matchResource`,
  `snippet`, rank helpers, `splitHighlight` (longest term first) and
  `VISIBLE_FIELDS` (fields already visible in a title, including repo, get no
  "why" line).
- `hooks/useSearchQuery.ts`: `?q=` read/write; returns `q`, `setQ`, `terms`
  and `debouncedQ` (250 ms) which feeds the timeline hooks and their keys.
- `components/search/`: `SearchContext` (active terms provided per page, so
  `SearchHighlight` needs no prop plumbing), `SearchHighlight`, `MatchWhy`,
  `SearchBar`, `SearchSuggestions`, `suggestions.ts` (grouping and ranking).
- `components/HomeHeader.tsx`: the home page's full-width header (logo, search,
  Unread only, Follow cmux, Settings). The worktree page places the bar after
  the "Open in editor" button.
- Home: the wide column height is 100dvh minus the measured header (border box)
  minus the `sm` gap. The header sits at `--mantine-z-index-app` with an
  opaque background, like the worktree page's sticky header, so content
  tooltips (one layer below, see `useTooltipLayer`) pass under it. Worktree
  page: a selected resource stays listed even when it doesn't match.
  Archived events picked from the dropdown open `EventDetailsModal`.
- Linked Resources (`lib/linkedSearch.ts`, `matchLinkedItem`): items and group
  items narrow to matches; empty groups and sections go; a failed section
  keeps its error. The hierarchy keeps paths to matches, expanded, with sibling
  folding off while searching; lazily loaded branches aren't searched (a note
  says so). The tab label counts matches.

### The narrowing line (`SearchSummary`)

Whenever a search, Unreads only or a filter narrows a pane, a line sits
**directly above its results** (below the pane's filters): "3 worktrees match
your search.", "N events match your filters.", "N resources match your search
and filters.", "N resources with unread events.", "N unread events match your
filters.", and so on, ending in `SeeEverythingLink` and an `Esc` hint. There
is no separate "Clear filters" control.

Which filters reach which pane (the `filtered` prop) is the scope table in
"Filters": the type and its subfilters reach the worktree cards, the feeds
and the resource lists (the Resources tab shares the same state); the event
categories only the feeds. Humans only (`useHumansOnly`, UI-wide and remembered like Unreads only) is a
filter of the feeds: the server drops bots' events (`author_type = 'bot'`)
and every `ci_*` event (`humans_only=true` on both timeline endpoints). It
reaches the home page's worktree cards only together with Unreads only, via
`has_human_unread` on `/api/worktrees` (an unread event the same two clauses
let through); it never narrows them alone. "Include archived" and sort are
not filters.

**My activity only** (`useMineOnly`) is a filter of the same feeds, a selected
resource's included: `mine_only=true` keeps watcher events whose `author_id` is
the user's own on that source (`selfid.MineSQL`, or `selfid.IsMine` in the
worktree timeline's scan) and task events whose actor is `user`. An agent
posting with the user's account therefore counts. An event with no recorded
author never does: CI, a PR closed without merging (GitHub does not say who
closed it), and a push whose commits have mixed authors or are not linked to a
GitHub account. It never reaches the worktree cards. It is held in memory, not
remembered by the browser: left on, it would hide everyone else's new activity.
With Unreads only the feed is always empty, since the user's own events are
never unread, and `SearchSummary`'s `note` says so.

**Bot accounts.** An event is a bot's when its `author_type` is `bot`: GitHub
says so for its `Bot` accounts, and the watcher library adds any login
matching the patterns in worktree's `config.yaml` (`github.bot_usernames`,
`jira.bot_usernames`; globs, case-insensitive, e.g. `*ci-bot*`) as it polls.
Stored events are brought into line by `markBotAuthors` (`bot_authors.go`,
over `watcherdb.MarkBotAuthors`) as polling starts and whenever a Settings
save changes a list. It only marks: removing a pattern does not un-mark.
`worktree setup` seeds `github.bot_usernames: ["*ci-bot*"]` into a config
that has never had a `github` block.

**Activity toggles.** Only /mini has a row of switches (`ActivityToggles`)
above its feed's filter buttons: Unreads only, Humans only, My activity only
and Include archived. The home page's are in its header `FiltersBar` (Unreads
only, and the Filters dropdown with Humans only, My activity only and Include
archived). The worktree page has no such row either: its header holds the
search bar (left, after Switch cmux, capped at 320px), then `FiltersBar`
(Unreads only and the Filters dropdown). That row wraps on a phone rather than
shrinking any control. The dropdown has no Include archived there, and while a
resource is selected it drops the event-category row, which a selected
resource's feed (fetched without event types) would ignore; Humans only, My
activity only and Unreads only still narrow that feed, and the type and subfilters still narrow
the resource list, which keeps the selected resource listed whatever they keep.
The subfilters narrow the unified feed by resource (`useWorktreeDetail` derives
the keys with `matchingKeys`, as the home page does). The feed is held while
the resources load, but a failed resources query fetches it unfiltered.

Each page provides `NarrowingContext` (`components/search/NarrowingContext`):
whether the search, Unreads only and any of its filters are on, and
`clearAll`, which clears all three (the page-independent half is
`useSeeEverything`). Esc (`SearchBar`'s `onEscape`/`escapeActive`) and the
link both run `clearAll`. The link names what that undoes (`clearLabel`):
"Clear search" or "Clear filters" when it is the only thing on, otherwise (or
for Unreads only) "See everything". The line appears on the home page's three
panes, the worktree page's resources and activity, a selected resource's
Activity tab and Linked Resources (search only there: those ignore Unreads
only and the filters). Lists pass `emptyText={null}` while narrowed, so no
"No …"/"Nothing matches" text repeats the line's "0 …". Activity's line waits
until the feed holds the results for the typed query (not mid-debounce).
Inline keys use `KeyHint`, a plain `Kbd` for now: aligning it to the line's
text (middle sat low, text-top high) is left to revisit.

Every modal and drawer's X carries an Esc hint, set in `theme.ts` from
`escCloseButtonProps`. A hand-placed `CloseButton` in a modal, like the task
modal's, spreads those props itself. The hint hides on a disabled X, on
devices without hover, and below 500px wide.

### The dropdown is removable

`SearchSuggestions` (with `suggestions.ts` and their tests) is mounted only by
`SearchBar`. Delete those files and the one mount to remove it; the page
filtering is independent.

- Rows render as elsewhere: a worktree under `CmuxWorkspaceLabel`, a resource
  as `ResourceCardBody`, an event as `EventRow` (global form, so archived
  events are labeled), a task as its panel row reads without the row's
  controls (state box, star, priority mark, title, `T8` id, plus the
  description's snippet when that is what matched). Display only: no buttons
  or links inside an option.
- The Tasks group (between Resources and Activity) searches the tasks the
  page's task panel lists (`useTasksPanel`'s `tasks`: its scope and Show
  completed), with `matchTask` (title, id, description). Open tasks rank
  before done ones, then by `rankTask` (0 for the exact id, as `rankResource`
  does for a key). Picking one goes through `go.task`, which on the home page
  routes to it (`useActivityPanel`'s `pickTask`: its one worktree, a choice of
  several, or over the page with none) and elsewhere opens its modal in
  place. A task event's row in the feed opens in place instead.
- Picking routes through the page's `go` (`buildSuggestions`). A task
  event's row opens its task (`go.task`; the feeds' rows open it through
  `onOpenTask`, with the event's details on top), never `go.event`: its
  pseudo-resource is nothing to select. The routing lives in
  `suggestions.ts`, not on the row, so Enter and a click agree and the row
  stays display-only.
- **Include archived (home page only).** `useHomeArchived` (`hooks/useHomeArchived.ts`)
  is ONE setting, owned by `HomePage` and handed to both `useActivityPanel`
  (its `archived` option; /mini omits it and keeps its own) and
  `SearchBar`'s `archivedToggle` prop, which puts the same `ArchivedToggle`
  at the top of the dropdown. Flipping either flips both; not persisted. On,
  the dropdown also reaches archived resources (`useArchivedResources`,
  `api.allResources({ archived: true })` (`GET /api/all-resources?archived=true`, see the endpoint table), keyed `["resources", "__archived__"]`,
  filtered to rows with `archived`) and archived tasks (`useTasks` with
  `{ completed: true, archived: true }`, filtered to `t.archived`); both
  queries are `enabled` only while it is on. An archived resource's row
  carries an "archived" badge and picks through `go.archivedResource`, which
  opens the read-only `ArchivedResourceModal` (the row, "Last followed in …",
  an Open link, `FollowInWorktreeMenu` navigating as `EventDetailsModal`'s
  `followIn` does). The worktree page and /mini pass no toggle.
- Sticky section headings with counts; up to 640 px wide and 70vh tall when
  wide, the full screen width (less the gutter) when narrow.
- A hint bar heads it, also when nothing matches ("Nothing matches your
  search"): "The page is also filtered as you type. View all results" (closes
  the dropdown; `Enter` shown while no row is highlighted) and, with rows,
  "↑ ↓ to navigate". The highlighted row is outlined and shows `Enter`.
- Arrow keys cycle through "no row highlighted" as a stop. The highlighted
  row resets when the suggestion count changes; a click pick closes it like
  Enter.

### Keys

- `/` focuses the bar when focus is not in a text field. The bar is
  `type="text" role="searchbox"` with autocorrect, autocapitalize,
  autocomplete and spellcheck off; the ✕ button empties the query only.
- Esc means "see everything" (`onEscape`/`escapeActive` on `SearchBar`): in
  the bar, even with the dropdown open, it clears the query and turns Unreads
  only off; with nothing to clear it closes the dropdown, then blurs the bar.
  A document-level Esc does the same unless the event is `defaultPrevented`,
  focus is in another text field (checkboxes and switches don't count), or a
  visible dialog/menu/listbox other than the bar's own is open. Hidden overlays
  (`aria-hidden`, `[hidden]`, `display:none`, `visibility:hidden`) are ignored.

## Link resources

A link resource tracks an arbitrary web page: worktree resolves its metadata
(title, description, favicon, preview image) once at add time and renders it in
an iframe. Unlike PR/Jira resources, links are **never polled and produce no
events**, so they never appear in any Activity feed and have no unread state.

**Link ID:** A link's ID is its **normalized URL** — scheme and host are
lowercased, the default port for the scheme is dropped, and the fragment is
stripped, but path and query are preserved exactly. This normalization ensures
that `https://github.com/example/repo` and `HTTPS://GITHUB.COM/example/repo`
resolve to the same ID.

**Metadata storage:** Link metadata lives in `watcher_resource_state` (the
same table as PR/Jira cached state), but worktree writes it directly rather
than through a poller. This is the only place worktree writes a `watcher_*`
row for a type the watcher library does not know about; the table is a generic
`(type, id) -> json` cache with no schema coupling to a specific source.

**No polling:** `pollAll` in `internal/webui/poller.go` dispatches per type by
name (PR, Jira, Slack); a type it never names is never polled. This is the
entire mechanism — there is no link-specific code in the poller that you could
accidentally activate. Adding a `"link"` case to that switch would break this
invariant and must never happen.

**Iframe sandboxing:** The frontend embeds links in an `<iframe>` with
`sandbox="allow-scripts allow-same-origin"`. The `allow-same-origin` flag
normally permits a sandbox escape when the frame can reach its embedder via
same-origin navigation. The `ui/src/lib/linkEmbed.ts` same-origin guard
**is what makes this safe**: it refuses to embed a URL that resolves to a
host reachable from worktree's own origin, so the frame is never actually
same-origin with the embedder and the escape route is blocked.

## Linked resources

The detail pane's **Linked Resources** tab lists what a PR, Jira issue or Slack
thread links to, grouped into sections. Assembly is in `internal/linked`
(pure; all access via `Sources` interfaces); the real adapters, cache and
routes are in `internal/webui/linked_api.go`. Tests inject fakes through the
`Server.LinkedSources` seam.

**Routes** (both `GET`, behind the normal session auth):

- `/api/linked-resources?type=pr|jira|slack&id=…[&resolve_links=1][&refresh=1]`
  returns a `linked.Result` (`fetched_at`, `count`, `sections[]`). Other types
  are 400; a source with no credentials is 503 (`ErrNotConfigured`); upstream
  failures are 502.
- `/api/linked-resources/children?key=ISSUE-1` returns `{items, more}`: the
  next level of the Jira hierarchy, used for lazy expansion of collapsed nodes.

**DTO:** Go in `internal/linked/types.go` (`Item`, `TreeNode`, `Group`,
`Section`, `Result`); TS mirror in `ui/src/api/types.ts`. `Item` field names
match `ResourceDTO` so the existing status icon and key rendering apply.
Section kinds: `git_pr`, `description`, `hierarchy`, `links`, `referenced_by`,
`thread`. A capped tree node carries `more: {url}` only (a JQL search on Jira;
`/search/jql` returns no total, so there is no overflow count). The favicon
field is `favicon`.

**Link context.** A row found in a PR body, a Jira description / Git Pull
Request field or a Slack thread carries `context: {before, label, after}`: the
link's displayed label and the text around it in the same block (paragraph,
list item, rich_text section). The watcher library supplies it as
`watcher.LinkRef` (`jira.ExtractADFLinks`, `slack.ExtractLinks`; PR markdown is
parsed locally by `ExtractMarkdownLinks`). `ClassifyLinks` attaches the context
of the FIRST occurrence of each (type, id). Plain links always get it (unless
the link is a bare URL alone in its block); PR / Jira / Slack rows only when
the label differs from the URL and from the item's own key (`PROJ-1`, `#7`,
`repo#7`, `owner/repo#7`), since the row already says that. `before`/`after`
are truncated server-side to about 60 runes at a word boundary, with `…`
marking the cut. The UI shows it as an italic dimmed line under the row, the
label being a link to the item. Hierarchy and "Linked work items" rows have no
context. `resolve` must preserve `Item.Context` when it replaces a Jira item.

**On-demand, never polled.** Linked resources are fetched when a resource is
selected and cached server-side for 2 minutes (`linkedTTL`); `refresh=1`
bypasses the read but stores the fresh value. They are deliberately not part of
`pollAll`. The `ttlCache` does per-key single-flight, recovers a panicking
computation into an error (waiters are released, the key never wedges), never
caches errors through `get` (`getErrTTL` caches them briefly, for PR
comments only), and does not cache results from cancelled requests (the
handlers return `ctx.Err()` so a cancelled build is dropped). Link metadata is
memoised separately per URL for 30 minutes (`cachedLinkResolver`).

**`resolve_links` gating.** Selection fetches with `resolve_links` off: that
yields the tab's count with no outbound page fetches (plain-URL rows are
`resolved: true` from the start; only their title/favicon arrive with
`resolve_links=1`). Opening the tab refetches with `resolve_links=1`, which resolves
titles/favicons through `linkmeta` (SSRF-safe via `safehttp`). The frontend
(`useLinkedResources`) carries data across that flip for the same resource only.

**Jira hierarchy** is built from `parent` plus `parent = KEY` searches via the
watcher `jira` client (`FetchLinkGraph`, `SearchSummaries`), not Epic Link /
Parent Link. The current issue's ancestors are expanded; siblings and other
branches are collapsed and expanded lazily via the children route.

**"Referenced by Jira"** for a PR reads only worktree's cached
`watcher_resource_state` (`jiraStateIndex`, matching `git_pull_request_urls` by
PR resource id). No Jira search is made. It needs `git_pull_request` in
`config.yaml`'s `jira.custom_fields` (`internal/jira.ConfiguredCustomFields`),
and only covers Jira issues already followed and polled.

**Frontend:** `ResourceDetailPane` adds the tab for pr/jira/slack (Slack's
`SlackThreadPane` keeps Thread as default and keeps its composer draft across
tab switches); components in `ui/src/components/linked/`. Row actions (Follow /
Details, GitHub / Jira / Slack or Open for a link, plus " (switch)" when
cmux already has it open, Copy link) use `LinkedActionsContext`,
supplied by `WorktreeDetailPage` (`requestFollow` opens the add modal with
Related preselected, `trackedResource`, `selectResource`). Switching resources
resets the tab to Activity/Thread.

## Dev workflow

- `make dev` uses `mprocs` to run two live-reloading processes side by side:
  - `air -- ui --api-only` — the Go API server, hot-rebuilt on Go file
    changes (falls back to a manual `go build` + one-shot run + instructions
    if `air` isn't installed/on `PATH`).
  - `cd ui && npm run dev` — the Vite dev server on port 5175, proxying
    `/api/*` to `http://localhost:8475` (see `ui/vite.config.ts`).
  - On exit, `make dev` kills anything still listening on 8475 (not 5175 —
    a known minor gap, harmless since Vite's dev server exits with mprocs).
- `make build` is the production path: `build-web` (npm build → `ui/dist`)
  then `build-cli` (embeds `ui/dist` into the Go binary).

## Update check

`update_check.go` compares the commit the binary was built from against
`mturley/worktree`'s `main`, at startup and every 15 minutes, through GitHub's
unauthenticated compare API (`/repos/mturley/worktree/compare/<commit>...main`;
the repo is public, and 4 requests an hour is well inside the 60/hour
anonymous limit). `ahead_by` in that response is how many commits `main` has
that the build lacks; above zero, `UpdateBanner` (polled every 5 minutes)
shows a dismissible banner at the top of every page, linking to the commit
list.

The build commit is the Go toolchain's `vcs.revision` stamp
(`cmd/version.go`'s `buildCommit`), which `make build` gets for free by
building inside the checkout. A `go run` or `go install …@version` has no
stamp, and the check is skipped. Every failure — notably a 404 for a binary
built from a commit that was never pushed — shows no banner, and a failed
request keeps the previous answer rather than clearing it.

## Responsiveness

The UI must stay usable in narrow widths (e.g. a cmux split pane, ~380px) —
this was explicitly verified (Playwright, 380px and 1400px) during the Phase
2 polish round. Patterns to preserve when adding UI:
- `Grid.Col` uses responsive `span={{ base: 12, sm: N }}` so columns stack
  vertically below the `sm` breakpoint instead of squeezing side-by-side
  (see `HomePage.tsx`, `WorktreeDetailPage.tsx`).
- Badge/text rows use `wrap="wrap"` (Mantine `Group`) and `overflowWrap:
  "anywhere"` on long text (titles, resource names) so nothing forces
  horizontal scroll (see `EventRow.tsx`, `ResourceCard.tsx`).
- Verify no horizontal scrollbar appears at ~380px when adding new rows/cards.

## Slack thread view

Phase 3 folded a previously separate app (`slack-mini`) into worktree as a
per-worktree "Slack" tab on `WorktreeDetailPage`, alongside "Overview". This
section maps the folded-in code; see `docs/reverse-engineering/slack-web-api.md`
for Slack Web API internals (auth, endpoints, payload shapes, quirks) — read
it before touching `github.com/mturley/watcher/slack` or Slack rendering.

### Backend packages

- **`github.com/mturley/watcher/slack`** (in the watcher library, NOT this
  repo, as of Phase 4) — the Slack Web API client (`client.go`, `types.go`,
  `normalize.go`). Owns every Slack payload quirk; returns domain structs
  (`Message`, `User`, `Thread`, `Reaction`, `File`, `Attachment`,
  `Block`/`Element`) — callers never see raw Slack JSON. `normalize.go`'s
  `normalizeMessage` is the single per-message mapper. It also carries the
  library's Slack timeline poller (`slack.Poll`). Was worktree's
  `internal/slackapi` through Phase 3; lifted into the library in Phase 4 so
  the poller, worktree's UI, and (later) agent-handler share one canonical
  Slack domain. Changing it is cross-repo work (see `.claude/CLAUDE.md`
  "Watcher library").
- **`internal/slackpoller`** — the LIVE-TAB poller: polls Slack threads for
  changes and fans out `ThreadUpdate` events to subscribers (one in-memory
  polling loop per `(channel, threadTS)` key, only while a thread is open in
  the UI, for near-real-time SSE updates). This is **not** the watcher
  library's Slack poller (that's `watcher/slack.Poll`, run from
  `internal/webui/poller.go`'s `pollAll` for durable timeline events) and
  **not** worktree's PR/Jira poll loop — three distinct pollers, don't
  conflate them (renamed from slack-mini's `internal/watcher`, unrelated to
  `github.com/mturley/watcher`). It now consumes the library's `slack.Client`
  / `slack.Thread` types.
- **`internal/slackcreds`** — loads Slack token/cookie/workspace domain from
  worktree's `watcher-auth.yaml` (`wconfig.Load` → `cfg.Slack()`) and builds a
  `github.com/mturley/watcher/slack.Client` (`slackcreds.Client()`).
- **`internal/slackurl`** — parses a Slack thread URL
  (`https://<workspace>.slack.com/archives/<channel>/p<ts>...`) into
  `(channel, threadTS)` and builds the canonical resource ID used to store it
  as a worktree resource (`ResourceID`).
- **`internal/setup/slack.go`** — the `worktree setup` step that walks the
  user through extracting their browser session token (`xoxc-...`) + cookie
  (`xoxd-...`) from Slack's web app dev tools, and writes them (+ workspace
  domain) to worktree's `watcher-auth.yaml` (`config.WatcherAuthPath()`) via
  the watcher library's config package. `setup.BuildPlan` sets `ConfigureSlack` when Slack isn't yet
  configured or `wcfg.Slack()` errors.

### Slack creds (`watcher-auth.yaml`)

Slack credentials live alongside Jira/GitHub creds in worktree's own
`watcher-auth.yaml` (`config.WatcherAuthPath()`:
`$XDG_CONFIG_HOME/worktree/watcher-auth.yaml` or
`~/.config/worktree/watcher-auth.yaml`, mode 0600), under `services.slack`.
No other tool reads or writes this file.
`SlackConfig` (added in watcher **v0.2.7**, pinned in `go.mod`) has three
fields: `token` (`xoxc-...`), `cookie` (the `d=` cookie, `xoxd-...`), and
`workspace_domain` (optional, e.g. `myworkspace` for
`myworkspace.slack.com`). Treat this file like a password — it's `0600`,
never committed, and tokens expire every 1-2 weeks (re-run `worktree setup`
to refresh).

### `webui.Server` wiring

`webui.Server` gains three Slack-related fields: `SlackClient
slack.Client` (from `github.com/mturley/watcher/slack`), `SlackPoller
*slackpoller.Poller`, `SlackDomain string`.
`runUI` (`cmd/ui.go`) attempts `slackcreds.Client()` at startup; on success it
wires all three fields and constructs the poller; on failure (no creds
configured) it leaves them `nil`/zero and logs "Slack not configured; Slack
tab will be unavailable" — the server still starts normally. Every
Slack-backed handler guards on `s.SlackClient == nil` (or, for the SSE
endpoint, `s.SlackPoller == nil` too) and calls `s.slackUnavailable(w)`, which
writes a `503` with body `"slack not configured; run worktree setup"`. There
is no send-allowlist (slack-mini had one; dropped in the fold-in — Slack
writes are otherwise unrestricted).

### HTTP API surface (Slack routes)

All registered in `registerAPI` alongside the existing routes, same JSON
conventions:

| Method | Path | Params | Response |
|---|---|---|---|
| GET | `/api/thread` | `channel`, `thread_ts` | `ThreadResponse` |
| POST | `/api/thread/mark-read` | body: `{channel, thread_ts}` | — |
| POST | `/api/thread/mark-unread` | body: `{channel, thread_ts}` | — |
| POST | `/api/thread/restore-read` | body: `{channel, thread_ts, last_read, through}` | 204; 409 if read past `through` since (see "Undo") |
| POST | `/api/thread/reply` | body: `{channel, thread_ts, text}` | — |
| POST | `/api/thread/react` | body: `{channel, thread_ts, message_ts, emoji}` | — |
| GET | `/api/slack-config` | — | `{workspaceDomain: string}` |
| GET | `/api/thread-events` | `channel`, `thread_ts` | SSE stream of `ThreadResponse` |
| GET | `/api/slack-autocomplete` | `trigger` (`@`/`:`/`#`), `q`, `channel` | `{results: AutocompleteItem[]}` |
| GET | `/api/slack-avatar` | proxied avatar image params | image bytes |
| GET | `/api/slack-emoji` | proxied emoji image params | image bytes |
| GET | `/api/slack-file` | proxied file params | file bytes |
| GET | `/api/jira-icon` | `url` (issue-type or priority icon on the configured Jira host) | image bytes |

**Image proxies.** All four share `handleImageProxyAuth(allowedHost,
authorize)` (`internal/webui/slack_proxy.go`): it pins the host, refuses
non-https, uses the SSRF-guarded transport from `image_proxy.go` (loopback,
RFC1918, link-local and the cloud-metadata address are all refused; 8 MiB
cap) and does not follow redirects. Only the credential differs per scheme —
`files.slack.com` gets the `d=` session cookie, `/api/jira-icon` gets Basic
auth from the watcher Jira config. Add a new proxy by passing an `authorize`
func, never by writing a second handler with its own security reasoning.

`/api/jira-icon`'s allowed host is derived from the configured Jira host
rather than a constant, so a cached state row carrying some other host's URL
cannot make the server fetch it.

**Correction (2026-08-25):** the received wisdom that Jira icon URLs need auth
— which is why agent-handler dropped real icons — was tested and does NOT hold
for `/rest/api/2/universal_avatar/...` on our instance: an unauthenticated
fetch returns the same bytes as the proxied one. A direct `<img src=iconUrl>`
would work there today. The proxy is kept because Jira Server/Data Center and
the older `/secure/viewavatar` and `/images/icons/issuetypes/` URL shapes do
require auth, and because proxying keeps the browser from calling the Jira
host (with whatever cookies it holds) on every resource card.

`ThreadResponse` (`internal/webui/slack.go`) is the enriched, normalized JSON
shape shared by `GET /api/thread` and the `/api/thread-events` SSE stream
(built once by `buildThreadResponse` so both stay consistent): channel,
channelName, threadTs, lastRead, latestReply, rootTs, unreadIndex,
currentUserId, messages (`[]MessageView`, each embedding `slack.Message`),
users (`map[string]slack.User`), emoji (`map[string]string`, filtered down
to only the names actually referenced in the thread). (`slack.*` types are
from `github.com/mturley/watcher/slack`.)

**Wire quirk:** `ThreadResponse`'s own top-level keys are camelCase (explicit
JSON tags), but the embedded `slack.Message` and its nested structs
serialize with Go's default PascalCase field names (e.g. `message.TS`,
`reaction.UserIDs`) since they don't carry JSON tags. The TS types in
`ui/src/api/slackApi.ts` mirror this split deliberately — don't "fix" it by
adding JSON tags to the library `slack` structs without checking every frontend
consumer. Nil slices/pointers marshal to `null`; the TS side guards for that.

`/api/thread-events` subscribes to `SlackPoller.Subscribe(channel, threadTS)`
and re-emits `buildThreadResponse` on every detected change, as an SSE
`event: message` with the JSON payload — separate from, and unrelated to, the
existing `/api/stream` timeline SSE endpoint.

### Composer autocomplete (`GET /api/slack-autocomplete`, `internal/webui/autocomplete.go`)

One endpoint behind all three composer triggers, dispatched on the `trigger`
query param:

- **`@`** — with an empty `q`, returns only the three specials
  (`@here`/`@channel`/`@everyone`) with no Slack call. With a non-empty `q`, it
  fires `SearchUsers` and `SearchUserGroups` concurrently (mirroring Slack's
  own client behaviour) and appends the specials after them. A user-search
  failure is fatal to the request; a group-search failure is logged and
  swallowed so the user list still comes back.
- **`:`** — makes **no `emojis/search` call**. It filters the custom-emoji map
  the server already caches (`slack.go`'s `emoji()`), sorted by match length
  then name so results are deterministic. Values that are still an
  `alias:<name>` indirection are skipped: `emoji.list` derefs only one level,
  so an alias whose target is a *standard* emoji stays literal, and it is not
  a URL (see the `emoji.list` section of the RE doc). The Unicode half of the
  emoji menu is matched client-side from node-emoji
  (`ui/src/lib/emoji.ts`'s `standardEmojiNames`, ranked the same way) and
  merged in by `localCandidates` — the server only ever knows about custom
  emoji, so without that half `:smi` finds nothing in a workspace with no
  custom `smile`. This path goes through the same TTL cache + single-flight
  as the other two triggers, and `emoji()` negatively caches a failed
  `emoji.list` for 60s: it is called on every debounced `:` keystroke, and
  caching only successes meant a failing `emoji.list` produced a fresh Slack
  call per keystroke.
- **`#`** — `SearchChannels`, empty `q` short-circuits to `[]`.

Every result is an `AutocompleteItem` (`{kind, id, label, detail?, avatar?,
imageUrl?, token}`, `kind` one of `user`/`group`/`special`/`channel`/`emoji`).
`token` is the load-bearing field: it is the exact, ready-to-insert mrkdwn
(`<@U…>`, `<!subteam^S…>`, `<!here>`, `<#C…|name>`, `:name:`) built by one set
of Go functions (`userToken`/`groupToken`/`specialToken`/`channelToken`/`emojiToken`)
with table tests, so mention encoding lives in exactly one place and the pill
the user sees cannot disagree with what gets posted.

**One deliberate exception:** candidates that never round-trip through the
server — thread participants and groups the thread view already has loaded,
plus the @here/@channel/@everyone specials — are built locally so the menu can
paint before any network round trip. `ui/src/components/slack/composer/tokens.ts`
mirrors the same builders for exactly that purpose; its test table mirrors the
Go table case for case, and each side carries a comment pointing at the other.
Anything the server returns already carries its own `token` and is used
as-is — `tokens.ts` is never consulted for remote results.

**Errors are JSON, and `degraded` means the lookup FAILED.** All three error
statuses (400 bad trigger, 401 auth, 502 upstream) go out through
`writeError` as `{"error": …}`. On the client, `slackApi.autocomplete()`
returns `null` for a failure and `[]` for a successful empty result (an abort
— the normal end of a superseded keystroke — also resolves `[]`), and
`useAutocomplete` raises the "workspace search unavailable" hint only on
`null`. Conflating the two made a query that simply matched nobody look like
a broken Slack session.

**A stored server answer is tagged with the query it answers.** `remote` state
carries its `(trigger, query)` and is ineligible for display until those match
the live ones. Clearing it on every keystroke would work too but blanks the
remote half of a menu the user may be arrowing through; leaving it untagged
was a real bug — the previous query's results stayed in the menu, highlighted,
through the debounce plus a Slack round trip, so Enter posted a mention of the
wrong person.

**Lookups run on a detached context.** The single-flight leader's `fn` gets
`context.WithoutCancel` plus a timeout (`detachedLookupContext`), because it
runs on behalf of every waiter: inheriting the leader's request cancellation
meant the composer's own debounce aborting one keystroke failed the lookup for
everybody waiting on it.

**Hybrid lookup and one-time reorder.** `useAutocomplete` (`composer/useAutocomplete.ts`)
computes local candidates synchronously from thread state
(`composer/candidates.ts`'s `localCandidates`) so the menu paints on the first
keystroke, then debounces (150ms) a server request and merges the response in
with `mergeCandidates`: dedup on `(kind, id)`, local entries win. Consequence
by design — the menu can reorder **once**, when remote results land, and never
again after that; the highlighted item is tracked by `(kind, id)` (see
`itemKey` in `AutocompleteMenu.tsx`) rather than by list index, specifically so
a merge landing mid-keystroke cannot move the selection out from under the
user's arrow keys.

**The TTL + single-flight cache is a requirement, not an optimisation.**
`autocompleteCache` (`internal/webui/autocomplete_cache.go`) sits in front of
every Slack-backed lookup with a 60s TTL: concurrent callers for the same key
block on one in-flight call rather than each firing their own request.
`docs/reverse-engineering/slack-web-api.md` records that bursts of
autocomplete-shaped calls got the user's own session token revoked twice in
twenty minutes — this cache (plus the frontend debounce) is what keeps
repeated prefixes and two panes on the same thread from multiplying Slack
traffic. Errors are deliberately not cached, so a transient failure doesn't
blank the menu for a minute.

The cache key (`autocompleteCacheKey`) is **length-prefixed**
(`"<len>:<field>"` per field, concatenated), not delimiter-joined. A plain
separator (`"|"`, `"\x00"`) can still collide: `q` and `channel` come straight
off a URL query string, and `net/url` will happily decode a percent-escaped
occurrence of any byte — including the delimiter itself — into the field
value. Length-prefixing makes the key unambiguous regardless of what bytes the
fields contain.

### Slack threads as worktree resources

A Slack thread is a worktree resource with `type: "slack"` (see
`resources.Add` call sites, e.g. `cmd/add.go`), keyed by
`slackurl.ResourceID(channel, threadTS)`. `worktree add <slack-thread-url>`
parses the URL via `internal/slackurl`, adds it as a resource, and the
existing resource list / `SlackCardBody` render it as a lightweight resource
card (channel + thread pointer) alongside PR/Jira cards — no enrichment via
`watcher_resource_state` yet (that's cached PR/Jira poll state; Slack threads
are fetched live instead, not through the poll-and-cache path). **Phase 4**
will add Slack *timeline* events (a real watcher-library Slack poller/source
writing to `watcher_events`). Slack threads now enrich through the same
cached `watcher_resource_state` path as PRs/Jira, which is what lets
`SlackCardBody` show channel, author and started/active timestamps.

### Frontend: the Slack thread view

**Phase B (2026-08-24) removed the Overview/Slack tab split and the thread
rail entirely.** A Slack thread is now selected exactly like a PR or a Jira
issue — it is a resource card in the worktree's resource list — and the
selected thread renders in `ResourceDetailPane` where a PR/Jira resource
would show its filtered activity feed. The resource list plus that pane is
the whole detail-page body.

- `ResourceDetailPane` branches on `resource.type === "slack"` and renders
  `SlackThreadPane` (`ui/src/components/SlackThreadPane.tsx`) instead of the
  `ResourceCard` + filtered `TimelineFeed` body. The PR/Jira body lives in a
  sibling `TimelineBody` component **specifically so the timeline query is
  never issued for a Slack thread** — hooks can't be called conditionally, so
  the split is what keeps the fetch from firing.
- `SlackThreadPane` maps the resource into the `Tab` shape the ported Slack UI
  expects (`slackTabFromResource`, splitting the `<channel>:<ts>` id on its
  first colon), calls `useThread`, and renders `ThreadView`. It owns the
  "Slack not configured" (503) alert and surfaces a failed custom
  name/description save inline.
- **No resource summary card sits above a Slack thread** — `ThreadView`
  already carries its own title/description header, so a card would be
  duplicate chrome. (Phase C revisits this: it wraps that existing header in
  a card to match the PR/Jira detail card, rather than adding a second one.)
- The responsive drilldown is unchanged: on narrow viewports selecting a
  thread replaces the list, with the same "← all resources for worktree"
  back control.
- **Removed in Phase B:** `components/SlackTab.tsx`,
  `components/slack/ThreadRailLabel.tsx`, `hooks/useTabMetas.ts`, and
  `hooks/useWorktreeSlackThreads.ts` — all orphaned when the rail went.
  `useNow`, `deriveThreadMeta` and `fallbackTitle` were **kept**: `ThreadView`
  still uses them.
  - The rail's author/channel and started/active metadata was not lost — the
    Slack `ResourceCard` already shows it from cached `watcher_resource_state`,
    without `useTabMetas`' per-thread live fetch on a 30s interval.
  - The rail's **unread dot** has no equivalent yet and was deliberately
    dropped rather than kept alive by re-fetching every thread. See
    `docs/ui-feature-roadmap.md`.
- **Removed dead code (2026-08-20):** the old slack-mini global tab strip
  (`slack/TabBar.tsx`, `slack/AddTabModal.tsx`), the in-app open-thread-as-tab
  helper (`lib/openThread.ts`), and the sessionStorage-backed tab helpers in
  `state/tabs.ts` — only `Tab` and `defaultTabName` remain there. `@dnd-kit/*`
  deps are unused (kept for the deferred drag-to-reorder feature).

- Empty state: there is no Slack-specific empty state any more. A worktree
  with no Slack threads simply has no Slack cards in its resource list, and
  the list's own "Add resource" button accepts a Slack thread URL.
- Unconfigured state (backend returns `503`, detected via
  `isNotConfigured(thread.error)` in `SlackThreadPane` checking for `"503"` in
  the error string): a distinct `Alert` telling the user Slack isn't configured — distinguished
  from a per-thread load failure so the user isn't told to retry something
  that requires `worktree setup` instead.
- Ported slack-mini UI components live under `ui/src/components/slack/`
  (`ThreadView`, `Message`, `RichText`, `BlockKit`, `Attachments`,
  `FileAttachments`, `ReactionPill`, `ActionBar`, `Composer`, `TabBar`, plus
  modals) and shared libs under `ui/src/lib/` (`mrkdwn.tsx`, `emoji.ts`,
  `renderEmoji.tsx`) — see "Slack conventions" in `.claude/CLAUDE.md` for the
  don't-reinvent rendering rules these follow.
- **Custom thread name/description**: an "Edit thread details" modal
  (reachable from the thread header) calls
  `api.setResourceMeta({type: "slack", id, name, description})` →
  `POST /api/resource-meta`, then refetches resources. The `ThreadView` header and the Slack
  `ResourceCard` both prefer `resource.custom_name` over the raw `channel:ts`
  id when set. The Overview tab's Slack resource card does the
  same (prefers `custom_name`, falling back to the raw id) — a real
  first-message-derived fallback (instead of the raw id) is deferred to
  Phase 4 / the poller-rethink, since Slack resources aren't enriched via
  `watcher_resource_state` today.

### Composer architecture (`ui/src/components/slack/Composer.tsx` + `composer/`)

The reply composer is a Lexical editor, not a plain `<textarea>`, so it can
render mentions as pills while still producing literal mrkdwn:

- It uses Lexical's `PlainTextPlugin`, not `RichTextPlugin` — formatting
  (`*bold*`, `_italic_`, `` `code` ``) is inserted as literal mrkdwn characters
  by the toolbar, never as rich formatting marks.
- Mentions are atomic `MentionNode` pills. The load-bearing trick is that
  `MentionNode.getTextContent()` returns the mrkdwn **token** (`<@U…>`, etc.),
  not the display label — which is what makes serializing the whole message
  exactly `$getRoot().getTextContent()`, with no separate serializer to drift
  out of sync with what the pills display.
- Escape-dismissal of the autocomplete menu needs to identify one specific
  trigger *occurrence* so it stays dismissed while the user keeps typing, but
  reopens for a genuinely different trigger. That identity lives in
  `composer/suppression.ts` as a pure re-anchoring function
  (`reanchorOffset`/`reanchorSuppression`) — it's the fourth design tried, the
  first three each had a degenerate input (an empty query, or a trigger at
  offset 0) that matched everything. It has one documented, accepted
  limitation: typing a new trigger character immediately before an already-
  dismissed one resolves the anchor onto the wrong occurrence (identical
  characters carry no positional information a diff can use to tell them
  apart). See the file's own comments and `suppression.test.ts` for the exact
  case.

## cmux integration

`internal/cmux` wraps the `cmux` CLI to show and switch/create workspaces from
the web UI (worktree cards get a workspace section above the title). A few
things constrain any change here:

- **Path matching happens in Go, not TypeScript**, because it has to resolve
  symlinks: `cmux.Match(workspaces, paths)` canonicalizes both sides exactly
  once via `Abs → EvalSymlinks → Clean`, then keys the result map by the
  caller's **original**, uncanonicalized path — a path with no match is
  simply absent from the map, never present with an empty slice. Frontend
  code must treat a missing key and an empty match list as the same thing.
- **No cmux failure ever produces a 5xx.** `GET /api/cmux` degrades to
  `{available: false}` on any error (cmux not installed, not running inside a
  cmux surface, CLI error) and the workspace card section renders nothing —
  there is no error state for "cmux isn't available," only an absence.
- `GET /api/cmux` is polled ~15s by a single shared TanStack query (not one
  per card) since it returns the full path→workspaces map in one call.
  `GET /api/cmux-groups` is comparatively expensive and is only fetched when
  a select/create modal actually opens.
- `POST /api/cmux/select` always follows a successful select with an
  `osascript` activate — there is no "select without switching focus" mode.
- Every server-side workspace lookup goes through `Server.listCmuxWorkspaces`,
  which honors the `cmuxList` test seam.

### Header actions (`ui/src/components/HeaderActions.tsx`)

Every page header (home and worktree, at both widths) ends at the top right
with three icon buttons, left to right:

- **Refresh watchers** (`RefreshWatchersButton`) — `POST /api/watchers/poll`;
  spins while any poll runs, the background loop's included. It is the only
  refresh button: the activity feeds have none of their own.
- **Watcher logs** (`watcherlog/WatcherLogsButton`) — opens the Watcher logs
  modal (see "Watcher log"). While any watcher in `GET /api/watchers` has
  `has_error` (its last error is newer than its last success) the icon is a
  red warning whose tooltip names the failing watchers. A watcher turned off
  in Settings is not failing.
- **Settings** (`SettingsButton`) — the Settings modal below.

The mini view (`MiniPage`) shows refresh and logs before "Open full UI ↗",
but not Settings (the mac app has its own), and opens the logs modal
full-screen, since its dropdown is too small for a modal.

### Settings modal (`settings*.go`, `ui/src/components/settings/`)

The Settings modal (the cog at the top right of every page header; see
"Header actions") has five tabs, organised by what they configure rather than
by file:

- **General** — worktree's `config.yaml` except `ui.*`, `jira.*` and
  `notifications.*`.
- **Connected Services** (`ConnectedServicesPanel`) — sub-tabs GitHub, Jira
  and Slack, each gathering every key for that service across files.
  Slack is `watcher-auth.yaml`. GitHub is `watcher-auth.yaml` (token) plus
  Polling (`config.yaml` `github.bot_usernames`). Jira spans both files:
  Connection (`watcher-auth.yaml` host, email, token), Issue detection
  (`config.yaml` `jira.projects`/`alias_hosts`) and Polling (`config.yaml`
  `jira.bot_usernames`/`custom_fields`, `JiraPollingSection`); each section
  names its file.
- **Notifications** — `notifications.*` (`NotificationsPanel`): "Enable
  notifications" and the custom command; see "Notifications".
- **UI Access** — the `ui.*` keys of worktree's `config.yaml`: password and
  remote access.
- **Devices** — login sessions; no draft.

There is still one draft per file and one Save; unsaved dots are per tab and
sub-tab (`settings/tabDirty.ts`), each covering only its own keys, since
config.yaml backs three tabs. A file's save error shows on every tab that
edits it. Each config tab and sub-tab opens with "These settings are
persisted to `<path>`" (paths come from `GET /api/settings`), listing every
file it writes.

**Routes** (`server.go`):

| Route | Does |
|---|---|
| `GET /api/settings` | Everything: environment (`in_cmux`, `worktrees_base_env`, `cert_names`), paths, `secrets` (`*_set` booleans only), and the worktree / watcher_auth / watcher_config sections read from disk. |
| `PUT /api/settings/worktree` | The whole worktree section (`settings.go`). |
| `PUT /api/settings/watcher-auth` | Non-secret `watcher-auth.yaml` fields: Jira host and email, Slack workspace domain. |
| `PUT /api/settings/watcher-config` | The watcher preferences in worktree's `config.yaml`: GitHub bot usernames, Jira bot usernames and custom fields. An absent `github` leaves that block alone; an emptied list is kept as `github: {}` once the block exists (so `worktree setup` does not reseed it). A changed bot list re-marks stored events (`markBotAuthors`). |
| `PUT /api/settings/credentials/{service}` | Replace a credential (`github`, `jira`, `slack`): validate, then write. |
| `POST /api/settings/credentials/{service}/test` | Test a credential without writing anything: a `token`/`cookie` in the body is a candidate tested in place of the stored value (Slack fills the other half from storage); without one, the stored value is tested. |
| `PUT /api/settings/password` | Replace `ui.password`. |

**Save model.** The frontend keeps one draft per file (`useSettingsDraft`)
and the modal has a single Save / Discard. Save issues one PUT per dirty
file, sequentially; a failed file does not stop the rest. Files that saved
stay saved and only the failed file stays dirty, with its error. The cmux toggle is part of the
worktree draft, so nothing (not even the live gate) changes until Save.
Closing with unsaved edits asks first; Discard resets every draft to the
server values. While Save runs, every field and button of the config tabs
is disabled (one native `<fieldset disabled>`); the tab list stays usable.

**Secrets wait for Save too.** Replace only *tests* the typed value (the
Test route with the candidate in the body, so nothing is written) and, if
it passes, holds it in `useSettingsDraft`'s pending secrets: in memory,
never in the query cache or browser storage. The field then shows
"Unsaved" and its Test button becomes Revert; its tab gets the unsaved dot.
The UI password has nothing to test and is simply held. A Slack half whose
partner is neither stored nor pending is held untested, and the replace at
Save checks the pair. Save writes pending secrets FIRST, each through the
validate-then-write replace route (Jira with the form's host and email, so
a host change plus a new token goes through together), then refetches and
adopts what those replaces changed in `watcher-auth.yaml` (Jira host/email, the
Slack domain) for any field the user hasn't edited, and only then saves
the files. A secret refused at Save stays pending with its error, and its
file's other edits are not saved. Revert drops one pending secret; Discard
drops them all.

**Secrets are write-only.** No response contains a token, cookie or the
password, only `*_set` booleans. The replace route validates against the real
service first (`credValidators`: `wgithub.Validate`, `wjira.Validate`,
`wslack.Validate`) and writes only on success; auth rejections and network
failures are both refused (422, "Nothing was saved"). Jira replace stores
host, email and token together. A Slack half-replace (only token or only
cookie) validates against the stored other half and keeps it; if the other
half isn't stored the replace is refused. The Slack workspace domain is
re-derived best-effort. Validation (up to ~20s) runs WITHOUT `settingsMu`;
only afterwards is the lock taken, `watcher-auth.yaml` reloaded, the change applied to
that fresh copy and saved, so a concurrent save is never overwritten. For a
Slack half-replace the stored other half is re-checked after the reload and
the request is refused with 409 "watcher-auth.yaml changed during validation; try
again" if it moved. The Test endpoint never sends the stored Jira
token to a host other than the saved one: a differing form host returns
kind `unsaved` ("Replace the token to test it with the new host."); an email
override is allowed. For the same reason `PUT /api/settings/watcher-auth`
refuses (400) a Jira host change while a Jira token is stored (hosts
compared with TrimSpace, trailing "/" trimmed, case-insensitive): the poller
would otherwise send the stored token to the new host. The user must Replace
the token together with the host. Email-only changes, and host changes when
no token is stored, are allowed. Password
replace stores the value verbatim (only blank is rejected), then swaps the
live password (`Security.SetPassword`); existing sessions stay valid.

**Writing.** Worktree `config.yaml` goes through the YAML node tree
(`internal/config/yamledit.go`, `editable.go`): comments, key order and
unknown keys survive, `~` and `$WORKTREES_BASE` are not expanded into the
file, a save with no change does not rewrite it, and writes are atomic
(temp file + rename, mode 0600) and parse the file once. `watcher-auth.yaml` is written through the library's typed
`(*Config).Save` (0600), which **drops YAML comments and unknown keys**
(unlike worktree's file) and uses a non-atomic write rather than
worktree's temp-file + rename, so a crash mid-write could truncate it. The
watcher-config handler edits only the watcher keys of `config.yaml`. Missing
files read as empty sections, and a PUT creates them.

**Live vs restart.** Live on save: the cmux gate, Jira alias hosts
(`jira.SetAliasHosts`) and the UI password. Read per request or per poll,
so effective without a restart: `jira.projects`, `worktrees_base`, the
editor and the watcher keys (`editor` is read by the `worktree open` CLI per
invocation, not by the server). `ui.https_port`, `ui.allowed_hosts` and
`ui.tls.*` need a restart; the Remote access section carries the badge
"Applies after restarting worktree ui". The server persists the file first
and moves live state only afterwards, so a failed write never leaves the
server disagreeing with the file.

**The guard test** (`settings_keys_test.go`). `settingsKeyPaths`
(`settings_keys.go`) lists every YAML key path the modal handles. The test
derives the key paths of two hard-coded root structs (worktree
`config.Config`, `wconfig.Config`) the way yaml.v3
does (untagged fields lowercased, `,inline` flattened, `Unmarshaler` and
`time.Time` treated as leaves) and fails on any key that is in neither
`settingsKeyPaths` nor `settingsKeyExclusions`, or that is listed but gone.
It cannot see the frontend, and a new config file or root struct must be
added to its roots by hand. There are currently no exclusions.

**The remote access toggle** ("Enable remote access", `ui.remote_access_disabled`,
absent = enabled) is `ui.remote_access_enabled` in the worktree DTO. A PUT
that omits it keeps the file's value rather than reading as off. It only
takes effect on restart; while it is off the UI greys out the rest of the
Remote access section.

**The port scan toggle** ("Scan for listening ports", `ui.port_scan_disabled`,
absent = enabled) is `port_scan_enabled` in the worktree DTO and part of the
worktree save. A PUT that changes it stores the flag on the server
(`SetPortScanDisabled`) and kicks the listeners hub so subscribers see the
new state at once; `cmd/ui.go` sets the initial state from config.

**The cmux toggle** ("Enable cmux features", `ui.cmux_features_disabled`,
absent = enabled) is part of the worktree save. It is refused (409) when the
server cannot reach cmux, and the UI greys the switch out with a tooltip
then (`GET /api/settings` -> `in_cmux`).

**The worktree-UI-tab toggle** ("Open worktree UI tabs in new cmux
workspaces", `ui.cmux_ui_tab_disabled`, absent = enabled) sits under the cmux
toggle on General and is part of the same worktree save. It is NOT a gate:
nothing checks it at request time except workspace creation, so a PUT just
stores it (`Server.cmuxUITab()`, set at startup by `SetCmuxUITabDisabled`
in `cmd/ui.go` and `cmd/headless.go`) and never 409s. With it off, both
creation paths — the web UI's `createCmuxWorkspace` (`cmux_api.go`) and the
CLI's `openCmuxWorkspace` (`cmd/root.go`, reading `cfg.UI.CmuxUITabDisabled`
directly) — pass an empty `uiURL` to `cmux.BuildLayout`, whose existing
fallback puts a plain terminal in the left pane. That terminal is not a
browser surface, so `PinBrowserTabs` skips it and it stays unpinned; the
right-hand PR/Jira tabs are still pinned as before.

**Every cmux feature is gated in Go, not TypeScript.** `Server.cmuxEnabled()`
is reachable (`cmuxReachable`: the `cmuxAvailable` seam or
`cmux.IsAvailable`) AND not disabled. Every cmux endpoint, the notes sync,
notification mode, the unread title sync and focus fan-out check it, so with
the toggle off the server behaves exactly as if cmux were not running and
the UI's existing `available` checks hide every cmux control with no
frontend gating of their own. New cmux features must check `cmuxEnabled()`,
never `cmux.IsAvailable()` directly. Exceptions, which use `cmuxReachable`:
the focus watch keeps its stream open (onCmuxFocus drops events instead, so
re-enabling needs no restart), and turning the toggle off runs
`cmuxUnreadStrip` to take existing `📬` prefixes off. The gate closes before
the strip, and the unread pass re-checks it under `cmuxTitleMu`, so a pass
already waiting cannot put a prefix back. After a change the modal
invalidates every query whose key starts with `cmux` plus `["session"]`;
other open tabs catch up on their next refetch.

### Open in editor (`editor_api.go`)

The worktree details card's top (above its tabs, on every tab) holds "Open in editor (`code`)" followed by "Review changes", and the diff view's breadcrumb has the same button after its title (the page header has the cmux button there instead). The server turns its
`POST /api/worktrees/open-editor {path}` into running the config's
`editor` (read from disk per request, like `GET /api/settings`) with the
worktree path, as `worktree open` does. The request waits for the command
to exit (`runEditor`), so the button spins while `code` launches and a
non-zero exit comes back with its stderr; after `editorWaitLimit` (20s) a
foreground editor is left running and the open counts as done. Only the config key counts, **not**
`$EDITOR`/`$VISUAL` as the CLI falls back to: the server has no terminal for
a terminal editor. With no editor set, the button is disabled with a tooltip
pointing at Settings → General. The path must be a registered worktree
(`registry.Get`), so the endpoint cannot pass the editor an arbitrary
argument. The button reads the modal's `["settings"]` query, so a save there
updates it at once.

### Code tab and diff view (`worktree_git_api.go`, `worktree_diff_api.go`, `ui/src/components/gitdiff/`)

The details card's old Environment tab is split: **Environment** keeps the
env/ports (env vars left, `NetworkPanel` right in a `Grid`, stacked below `sm`; the panel lists listening ports from `useListeners` with copy-PID and open-in-browser buttons, and links to Settings when scanning is off; the tab carries a ports badge while something listens) and sits after **Code**, which follows Notes. The tabs are Mantine's default size, as elsewhere. Above them, on every tab, the card shows the directory row (`DirectoryRow`, with a copy button; Back to notes and Delete sit at the right end of that row) and then `ReviewActions`: "Open in editor" and "Review changes". While the worktree has local review comments or unread PR comments, "Review changes" is filled in the unread blue, and its label counts both (`codeTabLabel`), from the view-less `GET /api/review-comments` list and the PR comments summary. Its counts poll every 5s on the Code tab and every 60s on the other tabs (a shared query polls at its fastest observer's interval, so an open diff view keeps 5s). **Code** (`GitDiffPanel`) shows the git summary (`GitSummary`:
merge-base against the base ref, ahead/behind, tracking branch, working
counts, background-fetch state) and a "Files changed" list (`FilesChangedList`)
with two selectors: the **base** (`merge-base` or `tracking`, `CompareSelect`)
and the **range** (`RangePicker`: All changes, or a run of first-parent commits
plus an optional Uncommitted entry). The card's tab label carries a badge from
the same data. `?diff[&file=<path>]` (`useDiffView`) opens the drill-down
(`DiffView`), which replaces the page body. Its file tree sidebar shows the
base and range selectors, then the Code tab's git details (`GitSummary` with
`oneColumn`: repo, branch, working tree, merge base, tracking ("Tracking",
shortened to fit), fetched, every label at one width), then the file filter and
the tree. The page passes the worktree's `repo` for those details. Neither
summary shows the worktree's last resource activity: it isn't git state.

**Endpoints** (all take a registered worktree `path`; an unregistered one is
refused):

- `GET /api/worktree-git?path=[&fetch=1]` returns `worktreeGitDTO`: `on_disk`,
  `fingerprint`, `working_fingerprint`, `branch`, `main_upstream`,
  `merge_base`, `vs_merge_base` / `vs_tracking` (`{ahead, behind}`),
  `tracking`, `working` (`staged/modified/untracked/files`), `fetch`
  (`gitfetch.State`: `last_ok_at`, `last_error`, `in_progress`). It sits
  **beside** `/api/worktree-info`, whose `git` field stays because
  `DeleteWorktreeButton` reads it. A worktree gone from disk returns
  `on_disk:false` and nothing else.
- `GET /api/worktree-diff/commits?path&base=` returns `{list_id, base_ref,
  merge_base, commits}`; the list is `git rev-list --first-parent
  <base-ref>..HEAD`.
- `GET /api/worktree-diff/files?path&base=[&from=&to=]` returns
  `{fingerprint, list_id, files}` (numstat + status per file).
- `GET /api/worktree-diff/patch?path&base=[&from=&to=][&ignore_ws=1]` returns
  `{list_id, working_fingerprint, old_rev, new_rev, patch}`; 413 past
  `gitutil.MaxPatchBytes`.
- `GET /api/worktree-diff/file?path&rev=&file=` returns `text/plain` contents
  at `rev`, so the view can expand unchanged lines.

**The merge-base ref** (`mergeBaseRef`, `base_ref.go`) is the worktree PR's base
branch on the remote whose URL is the PR's base repo (`upstream/main`,
`upstream/feature/x`) when that ref is fetched; otherwise `gitutil.MainUpstream`.
`GET /api/worktree-git` reports it as `main_upstream` and the PR's resource ID
as `pr`, set even when the ref falls back, so the UI can show the PR row.
Background fetch: `gitfetch.RemotesFor` maps each ref the handler uses to its
remote, whose default refspec covers every branch. When the PR's base remote is
known but does not have the base branch yet, `mergeBaseRefFetch` also reports
that remote and the handler adds it to what the fetcher gets, so the fallback
lasts only until a fetch brings the ref in. Review comments and the
diff endpoints resolve `merge-base` the same way (`Server.baseRefFor`).

**PR row.** The Git summary shows a `PR` row under Branch when the worktree has
a PR (the `pr` field): status icon, `#N` and title, with a `ResourceHoverCard`
on hover. The diff view sidebar shows the same row. Clicking it in the Code tab
selects the PR resource and collapses "Files changed"; in the diff view it
leaves the diff view and selects the PR. The PR's card (resource list and
detail pane) carries a "Checked out in this worktree" laptop marker.

A `base` other than `merge-base`/`tracking` is 400; a valid one the repo cannot
supply (no upstream, no tracking branch) is 409, which the UI shows as an
explanation. `from`/`to` go together (both omitted means All changes). Opening
a changed file in the editor reuses the editor endpoint ("Open in editor").

**Range resolution** (`gitutil.ResolveRange`). The new side is the run's newest
commit, or a **working-tree snapshot** when Uncommitted is included. The old
side is the run's oldest commit's `^1`, except that a run including the list's
**oldest** commit uses `merge-base(<run's newest end>, base-ref)` (HEAD when it
includes Uncommitted), so a branch that merged main never shows main's changes
as its own. Only Uncommitted selected: the old side is `HEAD`.

**Snapshot.** `gitutil.SnapshotWorkingTree` writes a tree object of the working
tree (tracked, staged and untracked, not ignored) using a scratch copy of the
index (`GIT_INDEX_FILE`), so the real index and the user's staging are never
touched.

**Rev-set security model.** `/file` serves blob contents at a rev, so it only
answers for revs `/patch` handed out for that same worktree (`revSet`: 30 min
TTL, 200 entries, oldest evicted); anything else is 404.

**Polling and fingerprints.** `useWorktreeGit` polls `/api/worktree-git` every
5s while the page is visible. `fingerprint` moves on commits, fetches, branch
switches and working-tree edits; `working_fingerprint` only on the last. Both,
and the `working` counts, come from **one** `git status -uall -z` per poll
(`gitutil.WorkingState`). Every `gitutil` git call runs with
`--no-optional-locks` (in `gitRaw`), so polling never refreshes the index under
`index.lock` and races the user's own commands; diff and log calls also pin
their output against user config (`--no-ext-diff --no-color --no-textconv`,
explicit `a/`/`b/` prefixes, `--no-show-signature`). The
diff hooks (`useDiffData`) refetch when it changes, keeping the previous answer
as placeholder only for the same worktree, base and (for files) range. The server computes the
fingerprint **before** snapshotting, so an edit landing mid-request makes the
next poll refetch rather than leaving a patch newer than its label. `list_id`
identifies the commit list; `useDiffSelection` stores it with the range and
falls back to All changes when the list changed underneath (rebase, new
commits), and the view labels its selectors with the pinned list while stale.

**Selection store.** `useDiffSelection` is one shared store per worktree path
(`useSyncExternalStore`) persisted to localStorage
(`worktree.diffSelection:<path>`), so the card badge and the Code tab move
together. Blocked or full storage degrades to a per-page-view selection.

**Background fetch** (`internal/gitfetch`). `New(ctx, interval)` takes the
server's lifetime context (the scheduler is created lazily and the context is
cancelled when `Serve` returns, killing in-flight fetches). The status poll,
with `fetch=1`, calls the non-blocking `Maybe(dir, remotes)`: deduped **per
repository** (not per worktree), one fetch per repo at a time, honours the
interval (failed attempts count), and **skips while a git lock file exists**
(the user's own git command is mid-flight; a skip does not count against the
interval). Remotes are those behind the compared refs (`RemotesFor`). It runs
`git fetch --prune --no-auto-maintenance --no-write-fetch-head <remote>` (FETCH_HEAD
stays the user's) with `GIT_TERMINAL_PROMPT=0`,
`GIT_ASKPASS`/`SSH_ASKPASS` cleared, `GCM_INTERACTIVE=never` and ssh
`BatchMode`, 60s timeout, so it can never prompt (`fetchCommand`). `last_error`
is redacted (`redactError`: URL credentials become `***@`) and capped at 500
characters. Settings → General: `git.background_fetch`
is read **per request** (applies at once); `git.fetch_interval` is read **when
the scheduler is created**, so a change applies after `worktree ui` restarts.

**Frontend gotchas.**

- The diff view is the page's **one deliberate inner scroller**: pierre's
  `Virtualizer` must own its scroll container, so `DiffView` sizes itself to
  the space below the pinned header (see the comment in `WorktreeDetailPage`).
  Everywhere else the page keeps its single scroller.
- `DiffView` is `lazy()`-loaded as its own chunk; `@pierre/diffs` is fetched
  the first time someone opens a diff, never on a plain page load. It sits in
  `DiffViewBoundary` (its own module, outside the chunk), which shows a Reload
  prompt if the chunk fails; `installPreloadReload` reloads the page once on
  `vite:preloadError` (a build replaced by `make install`), with a 10s
  sessionStorage guard against looping. A failed commit list shows its error
  rather than "Loading…".
- The worker must be `@pierre/diffs/worker/worker-portable.js?worker` (the
  plain `worker.js` fails under Vite), with no theme override on the pool.
- Esc clears a query in the search bar before anything else, wherever it is
  pressed. Then, in the diff view, it closes the review comments sidebar if
  open, and otherwise leaves the view (as does the breadcrumb's
  "← Worktree details", where its hint sits); then, with the details card off
  Notes, it returns it to Notes (its hint on the Notes tab), and only then
  clears Unreads only and filters, deselects or leaves the worktree. Only one
  control hints Esc at a time: with a query, the bar's hint beside it is the
  only one (the narrowing lines drop theirs). In the search bar Esc stays the
  search's.

#### Review comments (`internal/reviewcomments`, `review_comments_api.go`, `review_comments_resolve.go`)

Draft comments on lines or ranges of the diff, kept per worktree, shown inline
and in a sidebar, and copied as one prompt for an agent ("Copy comments for
agent"). Nothing is posted anywhere; `source` is always `draft`, and the DTO's
`source` / `author` / `editable` leave room for read-only PR comments later.

**Table `review_comments`** (migrate.go; the name must not start with
`watcher_`). Rows are keyed by `wdb.Subscriber(path)` (column `worktree`).
Unlike notes they are deleted with the worktree: `resources.RemoveAll` calls
`reviewcomments.DeleteAll`, which covers unregister. Columns: `file`, `side`
(`old`/`new` = GitHub LEFT/RIGHT), `start_line`/`end_line`, `rev`, `base`
(`merge-base`/`tracking`), `base_ref`, `range_from`/`range_to` (empty for All
changes), `snippet`/`context_before`/`context_after` (JSON arrays of lines),
`body`, `source`, `version`, `created_at`/`updated_at`. **Anchors are
immutable**: lines, snippet and context are written once at create and no
client ever writes a position; only `body` (with `version`, `updated_at`)
changes.

**Create captures the anchor on the server.** `POST /api/review-comments`
takes `{path, file, side, start_line, end_line, body, base, from, to, old_rev,
new_rev}`. The rev for the side must be one `/patch` handed out (`revSet`,
else 404 "unknown rev"); the server reads the file there (`gitutil.ShowFile`)
and `reviewcomments.Capture` takes the snippet and `ContextLines = 3` lines each
side, so a client cannot lie about what the lines said. Stored `rev` is the sha
when the rev is a commit (`gitutil.IsCommit`); for a working-tree snapshot it
is HEAD's sha if the file's blob equals HEAD's (`gitutil.BlobSHA`), else
`"uncommitted"`. `store.Create` also rejects an anchor whose `End` is not
`Start + len(Snippet) - 1` (Resolve trusts a loaded anchor). Text must be
non-blank and at most 64 KiB; `file` must be `filepath.IsLocal`.

**Routes** (no wildcard path params; POST bodies are JSON, as
`guardMutations` requires; the path is a registered worktree):

- `GET /api/review-comments?path=[&old_rev=&new_rev=]` returns `{comments}`,
  each a `reviewCommentItem`: the comment DTO (context lines are never sent;
  `snippet` is) plus `view` and `prompt`. The two revs go together and must be
  ones `/patch` handed out. They expire 30 minutes after last use (`revSet.has`
  renews an entry on every hit, so a view whose list is polled keeps its
  revs); then the list answers 404 "unknown rev" and the UI reloads the shown
  view's own request once per rev pair, which hands out fresh ones. It never
  does so while a comment is being edited or written on screen (an inline
  edit draft for a listed comment, a sidebar one while the sidebar is open,
  or a pending new comment): the reload would move the diff under the editor.
  A sidebar edit hidden by closing the sidebar doesn't hold it back; its
  draft lives in the store and outlives the reload. The reload runs as soon
  as the last such editor closes, without waiting for a poll.
- `POST /api/review-comments` creates (201, the DTO).
- `POST /api/review-comments/update` `{path, id, version, body}`: a stale
  `version` is 409 with `{error, comment}` (the current comment); a missing
  comment is 404.
- `POST /api/review-comments/delete` `{path, id}` (204; deleting a missing
  comment succeeds) and `POST /api/review-comments/clear` `{path}` (204).

**Two positions per comment.** Both are recomputed on every list by a pure
function (`reviewcomments.Resolve`), never stored.

- `view`: where the comment sits in the diff the client shows (present only
  when revs were given). `status` is `shown` (with `start_line`/`end_line`
  and `moved`), `outdated` (new side, file in the view, snippet gone),
  `not_in_view` or `outside_changes`. A comment whose file is not among the
  view's changed files is `not_in_view` when its file is changed in All
  changes for the comment's own base, else `outside_changes`. An old-side
  comment that no longer matches the old side is `not_in_view`, not out of
  date.
- `prompt`: where it sits in the **working tree** (read from disk, a
  regular file only), which is what an agent will edit. `current`, `moved`,
  `outdated` (original lines kept), or `removed` for every old-side comment
  (it is about code that no longer exists). Anchors come from git objects,
  but an `eol=crlf` / `core.autocrlf` checkout has CRLF on disk for an LF
  blob, so when the working-tree lines end in `\r` and the anchor's do not,
  one trailing `\r` is dropped from each working-tree line first
  (`matchAnchorEOL`; only in that direction).

**Resolve** (`anchor.go`). If the snippet and both context sides match at the
stored lines, `current`. Otherwise it scans every position: exactly one full
match (snippet + context) is `moved`; failing that, exactly one snippet-only
match is `moved` too, unless the snippet is **low-information** (no line has
a Unicode letter or digit, e.g. a lone `}`), which never moves on the snippet
alone. An informative snippet whose context changed therefore still follows
its lines. Anything else is `outdated`. Context is clipped at file edges, and
`SplitLines` keeps a `\r` and ignores one trailing newline.

**Caches and lock** (`reviewResolver`, created lazily on the server). Only
**inputs** are cached: file contents at revs `/patch` handed out (immutable
shas and snapshot trees; **successful reads only**, so a failed git read is
retried on the next request), changed-file lists between two such revs, and
All-changes file sets keyed by dir, base and working-tree fingerprint. Each
cache is cleared whole at 512 entries. Working-tree files are read per
request. Resolution runs under a **per-worktree mutex**, so concurrent lists
do not build the same snapshot tree twice. The list is sorted by file, then
the shown line (else the stored one), then id.

**Editing from two places.** Clients poll the list every 5s while the diff
is open (`useReviewComments`) and invalidate after their own writes; there
is no push. An edit carries the `version` it **started from** (recorded when
edit mode opens), never the polled one, so another client's save in the
meantime is a 409, not a silent overwrite. A 409 keeps the user's text under
"Changed elsewhere — your text is kept below" beside the current comment, and
the next save carries that comment's version. A 404 on save (deleted
elsewhere) moves the card's text into `useDeletedDrafts`, an in-memory
per-path store, with the view (`old_rev..new_rev`) its position belongs to.
The "Deleted elsewhere" tombstone shows in the sidebar until dismissed, and
inline at its last position only while that same view is shown (a tombstone
with no known view stays sidebar-only).

**Editor drafts survive remounts.** pierre keys annotation slots by index, so
an inline card remounts whenever an earlier annotation in its file appears or
disappears. Open editors therefore keep their state in `useEditorDraft`, an
in-memory module store keyed per path: edits by `edit:<variant>:<id>` (text,
start version, any conflict; inline and sidebar cards edit independently),
and the one new comment under `new` with the target it was typed for
(`newDraftTarget`: view revs, file, side, lines). Cards restore from it on
mount and clear it on a successful save or cancel. Saves use `mutateAsync`,
whose promise settles even if the card remounted meanwhile. The draft also
holds the save in flight (`saving`, the button's key) and the last save's
`error`, so a card that remounts mid-save stays busy, can't send it twice,
and still shows a failure. PR replies (`reply:<thread id>`) work the same
way. The new comment's draft is dropped once abandoned: on a view change
(`dropAbandonedNewDraft`) or when a comment starts on other lines, unless
its save is still running. A finished new comment names its lines to
`onPendingDone`, and `DiffView` closes the editor only if it still shows
them (`sameTarget`), since a save can end after another comment started.
`useEditingCommentIds` tells `DiffView` which comments are being edited.

**No stale positions on a new patch.** While the list is react-query
placeholder data (the previous view's, after a Refresh or view change),
`DiffView` gives `DiffBody` no comments; the sidebar keeps showing the list.
Otherwise the query's array goes to `DiffBody` as is, for stable
annotations.

**Frontend.**

- Selection to target (`commentRange.ts`): pierre's line selection becomes
  `{file, side, start, end}`. A context click on the old side maps to its
  new-side line (`oldToNew`), a range containing a removed line stays
  old-side, and a selection whose ends are on different sides clamps to the
  starting side.
- A file with a shown comment outside every hunk renders with pierre
  `options.expandUnchanged: true` so the line exists to annotate. Comments sit
  as pierre annotations under the line they end on; the gutter "+" starts one.
- `ReviewCommentCard` is the one card for inline and sidebar (`variant`), with
  per-source styling (`SOURCE_STYLE`). Badge `Out of date`; notes
  `Not in this view` / `Outside the changes` (jump disabled with that reason).
  `Moved` comments show the new lines. Inline cards start with an author line from `SOURCE_STYLE` (`You (local)`, tooltip `Part of your local review, not submitted anywhere.`) and, while the sidebar is closed, a `View all and copy` link that opens it. The body renders as Markdown (`NotesMarkdown`; the card sets the text font, since inline it sits in pierre's monospace). In the sidebar the `file:lines` label is the jump control. Delete asks first (`DeleteCommentModal`,
  `Delete the comment on file:lines?`).
- `NewCommentCard`'s submit reads `Start local review` (tooltip `Start
  collecting comments locally to hand off to an agent`) while the view's list
  is empty, else `Add local comment`. It reads that list through the same
  query as `DiffView`, so it adds no request.
- Jump (`scrollToComment`) scrolls to the file, then centres the card, looking
  **only inside the diff scroller** (`.diff-body-scroller`), since the sidebar
  holds a copy with the same id. Jumping to a `not_in_view` comment sets the
  selection's base to the comment's and reloads, then scrolls once it is shown.
- The file tree (`DiffFileTree`) marks every file a comment was made on with
  the unread blue dot (`UnreadMarkerDot`, labelled `has comments`), and
  remembers each directory's folding across filtering (Mantine's `Tree`
  rebuilds its expanded state from the visible nodes alone).
- The gutter "+" keeps pierre's line selection **controlled**
  (`selectedLines`, held only while a "+" drag lasts). Uncontrolled, pierre
  keeps the selection after the press, pins the "+" to it and starts every
  later press from it, so no other line could start a comment.
  `CommentEditor` focuses itself by retrying for a few frames rather than
  `autoFocus`, because pierre attaches an annotation slot to the page only
  after React has mounted into it.
- `ReviewSidebar` (opened by the breadcrumb's `Pending local review comments (N)`, filled in the unread blue, which reads `Close comments sidebar` (light primary, Esc hint inside) while it is open and is its only close control when wide; the narrow drawer's title is `Local review comments`) holds `Copy comments for agent`
  (`SendToAgentModal`: `buildPrompt` text, `Copy to clipboard` / `Copied`) and
  `Clear all` (`ClearCommentsModal`, titled `Clear comments`). The prompt uses each comment's
  `prompt` position: `file:lines`, `removed line, previously N`, or `out of
  date`, with the snippet in a fence longer than any backtick run inside it.
  Open state is sessionStorage `worktree.reviewSidebar` (`useReviewSidebar`).
  The sidebar mounts while open and stays mounted until closed: polls never
  mount or unmount it, and neither does a Refresh's interval with nothing
  loaded. A remembered-open sidebar with nothing to show is closed once on
  entry; after that it closes only when Mike's own action empties it (the
  last local comment deleted or cleared, or a deleted-elsewhere draft
  dismissed, with no PR threads pinned or counted). See "PR comments" for
  what else keeps it open. Below the wide breakpoint it is a right-hand
  Drawer.
- Esc ladder in the diff: a search query, then the review sidebar, then
  leaving the diff. One Esc hint at a time (on `Close comments sidebar`
  while it is open); on narrow screens the Drawer owns Esc.

#### PR comments (`internal/prcomments`, `pr_comments_api.go`, `pr_threads_place.go`)

The open PR's review threads are shown read-only in the diff view and sidebar, beside the drafts.

**Routes.** `GET /api/pr-comments` (summary: counts, fingerprint, unread ids), `GET /api/pr-comments/threads` (threads placed against the diff's revs) and `GET /api/pr-comments/locate?event_id=&prefer_path=` (for a `pr_review_comment` event: answers `{path, comment_id}`, a registered worktree whose `worktreePR` is the event's PR (its current branch tracks that PR), `prefer_path` when it qualifies, else the first, and the GitHub comment id the event is about; 404 when any part can't be found; it only considers `worktree:` subscribers). Each answers with a state: `ok`, `off` (GitHub watcher disabled; gated on the toggle), `no_token` (also when `watcher-auth.yaml` can't be read, which is logged once per distinct error), `no_pr` or `error`. The summary and threads carry a `fingerprint` only when `ok`. The PR is the worktree's PR (see "PR matching" below); among several matches a primary resource wins, then the most recently updated. Threads come from the watcher library's `github.FetchReviewThreads` (paginated, comment ids are `fullDatabaseId`, needs watcher v0.17.0).

**Caches.** `prsum|` holds the summary for 10 minutes, `prthreads|` the threads for 60 seconds. A failed fetch is cached for 20 seconds (`prErrorTTL`, through `ttlCache.getErrTTL`), so a failing GitHub is asked at most once per 20 s however many clients poll; the linked-resources callers keep `get`, which never caches errors.

**Placement** (`pr_threads_place.go`). A thread anchors at its OriginalCommit, falling back to the comment's current Commit with Line/StartLine. LEFT (old-side) threads use `merge-base(commit, baseRefOid)`. A commit that is not local gives `unavailable` (sidebar only); so does any GitHub-supplied oid (`OriginalCommit`, `Commit`, `BaseRefOid`) that isn't a full object id (`^[0-9a-f]{40,64}$`), which is never passed to git. GitHub's own `outdated` doesn't change placement: such a thread is still shown inline (uncollapsed unless resolved) wherever its lines match, with the Outdated badge, and is sidebar-only when they don't.

**Fingerprint raises Refresh.** `prcomments.Fingerprint` covers ids, resolved flags and edit times. `usePRCommentsSummary` polls every 5 s (the server cache keeps GitHub calls to the cache cadence); a changed fingerprint raises the Refresh strip ("New PR comments ·"). Fingerprints are compared only when the summary and the threads are both `ok`: a failed or unavailable summary (a GitHub blip) never raises Refresh, and the PR tab keeps the pinned threads with the summary's state as a notice above them (the threads' own notice when they failed). A PR-only Refresh reloads only the threads, never the patch.

**Threads hook.** `usePRThreads` is pinned per view, with a refresh key. A placeholder is kept only while the revs are unchanged. The sidebar mounts while open when there are local comments, pinned threads, or open threads in the summary counts (or Mike just opened it), and then stays mounted until closed, so a GitHub-side resolve or a poll never reflows the diff. It never auto-closes on a poll result (see the review sidebar above for its one auto-close). When the pinned list is empty but the summary counts open threads (the view opened before the review existed), the PR tab shows "New PR comments" with a Refresh button; that click loads the threads. The toolbar and Code tab labels use the summary counts (open threads), not the pinned list.

**UI.** The sidebar has Local / PR tabs (`worktree.reviewSidebarTab`, sessionStorage). The toolbar button opens it on the PR tab when it counts only PR comments. The "Show in diff view" switch is `worktree.showPRComments` (localStorage, default on). `PRThreadCard` is grape. Its sidebar `file:line` jump link works only for a thread drawn in the diff (`shown`); any other thread's link is disabled, with a tooltip saying why (out of date, not in this view, outside the changes, or its commit isn't local). Its unread dot and Mark all read (on the first comment's header row, beside its links) sit in slots that are always laid out, so unread changes never resize the card. Comment bodies render images as links (`NotesMarkdown`'s `imagesAsLinks`), never loading them. `&prcomment=<id>` on the Code tab URL scrolls to a comment, handled once per value; the activity modal's "Go to comment in diff view" button uses the locate route.

**Events and unread.** The poller tags `pr_review_comment` events `comment:<id>` (`db.EventsForResourceByType` reads them). `prcomments.MatchEvents` matches by tag first, then by the fallback title "Review comment by <author> on <path>" plus `ExternalTS`; `UnreadIDs` yields the unread comment ids. Mark all read uses `MarkAllReadButton`'s single form with `onMarked`, so dots clear without waiting for Refresh.

**Writing to the PR** (`pr_write_api.go`, `pr_post.go`; watcher >= v0.19.0). The one place worktree writes to GitHub, always from an explicit click. Routes: `GET /api/pr-write/check` (`{review:{postable,reason,stale_pending_commit}, single:{postable,reason}}`), `POST /api/pr-write/comment` and `/reply` (each with mode `review|single`), `GET /api/pr-write/review` (the Submit dialog's data, with `stale_pending_commit` and `blocked_reason`) and `POST /api/pr-write/submit`. Every route needs a PR and the GitHub watcher on, and refuses an empty token. The summary gains `pending_comments`, `viewer_is_author`, `stale_pending_commit` and `pr.title`.

- **PR matching** (`worktreePR`, `worktree_pr.go`; rule in `prcomments.PickPR`). A followed PR is the worktree's PR when the current branch's upstream is its head branch on a remote whose URL is the head repo, or `refs/pull/<N>/head` on the base repo's remote. It reads the cached poller state (`head_ref_name`, `base_ref_name`, `head_repo_owner`, `head_repo_name`; needs watcher >= v0.25.0) and local git only, never GitHub, so it works with the watcher off or no token. The locate route matches the same way.
- **Postability** (`pr_post.go`). The target commit is the pending review's commit for PR-review writes, and the PR head for single comments and the "single" verdict. Reasons: `on uncommitted changes`, `on a commit not pushed to the PR`, `newer than your pending review`, `out of date`, `not part of the PR's changes`. Hunks come from `gitutil.DiffHunks`, pinned with `--inter-hunk-context=0 --diff-algorithm=myers --indent-heuristic`, which also returns a rename map. The old side is checked at `merge-base` and posted as LEFT under the new path.
- **Missing commits** trigger one synchronous targeted fetch (`+refs/pull/N/head:refs/pr-review/N`, plus the base and pending commits by id, 30 s timeout), so the GET check may block for up to 30 s. It is skipped when Background fetch is off. A failure is negatively cached for 60 s, keyed by head and pending commit. The fetch is `gitfetch.FetchRefs`: the background fetch's never-prompt rules and `--no-write-fetch-head`, and its error is redacted with `redactError` before it is returned (the caller logs it), so remote URL credentials never reach the log.
- **Pending review gate on single writes.** GitHub refuses a REST single comment or reply (422, one pending review per pull request) while the viewer has a pending review. So while the write context has one, the check's `single` verdict is unpostable with `You have a pending review on PR #N; add to it or submit it first`, and `POST /comment` and `/reply` in `single` mode answer 409 with that reason before any write. The gate is one function, `singleBlockedByPending` (plus `refuseSingleWhilePending`), easy to lift if GitHub turns out to accept them; the copy is mirrored as `pendingBlocksSingleReason` in `prWriteCopy.ts`. In the UI, "Comment on PR" takes the check's reason; "Reply on PR" is disabled with it whenever a pending review is known (`pending_comments > 0`, a `stale_pending_commit`, or a pending comment in the thread).
- **Writes** use the library's `FetchPRWriteContext` (pages through all pending comments), the GraphQL `StartReview` / `AddReviewThread` / `AddReviewReply` / `SubmitReview`, and REST `PostComment` / `PostReply`. Comment and reply writes drop the cached write context (`prctx|<id>`) first, as submit does, so they act on a fresh one. `ttlCache.del` bumps a per-key generation, so a fetch already in flight when its key is dropped answers its own callers but never stores its stale value, and a later get computes afresh. `FetchReviewThreads` fails closed on any GraphQL error, even a partial result (watcher >= v0.19.1).
- **Submit** runs under a per-worktree lock. It answers 409 when the head moved, and when commits are missing with local comments included.
- **Reconciliation.** `review_comments` gains `github_comment_id` and `github_sent_version` (migration). Ids are saved as each add returns. Reconcile (`reconcileSent`) runs at the start and end of a submit, against the pending ids plus the threads' comment ids. A present comment is deleted at the version it was sent at. One still unconfirmed in the same request withholds the submit (502). One absent in a later request, or one edited since it was sent, has its id cleared, so it is local again and can be re-added. The read-back is retried once. Opening the Submit dialog (`GET /api/pr-write/review`) runs the deleting part only, under the same per-worktree lock, so a comment already in the pending review is never listed both pending and local; it clears no ids. A row edited since it was sent stays listed as local, since a submit would add it again.
- **UI.** The new-comment editor has three buttons and Reply has two (labels and tooltips in `prWriteCopy.ts`); the GitHub buttons are hidden without a PR and disabled with a reason when GitHub can't be written to. A poll never takes them away: Reply follows the thread card's own `pr` (from the pinned threads), the new-comment editor keeps the last known PR for its lifetime, and `SubmitReviewButton` keeps an open dialog mounted when the summary loses the PR; disabled reasons follow the current summary. The dialog's Submit is disabled while its data is refetching (a reopen's first paint is the last opening's), and a 200 submit carrying `error` (submitted, but listing local rows failed) is a success: toast, close, and a warning toast. `SubmitReviewModal`; `SubmitReviewButton` sits on the Local tab and in the PR tab's pending notice. The PR tab is labelled `· pending review` and shows the stale notice; the toolbar and Code tab labels include `pending PR review`. The PR tab's `PR #N` link is a real `<a href>` (`useDiffView().leaveHref`) that opens the PR's resource view.
- **Tests** in `internal/webui` can't reach GitHub: `ghLib` (`gh_lib.go`) is swapped for erroring functions in `TestMain`, and `HOME` points at a temp dir (`XDG_CONFIG_HOME` and the other config variables are cleared).

### Watcher toggles (`watchers.go`, `config.WatchersConfig`, `WatcherAlert`)

Each service can be turned off: `watchers: {github, jira, slack}` in
worktree's `config.yaml`, where only `false` is ever written and a missing key
means on. It is worktree-only: agent-handler, the library's other consumer,
keeps polling. The toggles sit at the top of each Connected Services sub-tab
(saved through the footer like everything else) and `worktree setup` asks
for each, defaulting to the current state so `--yes` never re-enables one;
a "no" there skips that service's credential checks.

**Off means worktree never contacts the service or uses its credentials.**
The server holds one gate per service (`githubOff`/`jiraOff`/`slackOff`,
moved live by `PUT /api/settings/worktree`), checked by:

- `pollAll` / `pollOne`, before the service's credentials are even read;
- `linkedSources` (an off service's source is nil, so the builder treats it
  as unconfigured and its links list unenriched) and the linked routes,
  which return 503 "The X watcher is disabled in Settings" for a resource of
  that service — the Linked tab shows that as a note, not an error;
- self-identity lookups (refused per call, so the 10-minute retry resolves
  them once the watcher is back on);
- the credential test and replace routes (result kind `disabled`; the modal
  also disables the fields while the toggle is off, and Save holds back a
  pending secret for a service turned off);
- Slack: the client is wrapped once at startup (`GateSlack`), and the
  live-thread poller is given the wrapped one, so every call fails with
  `ErrWatcherDisabled` without touching the network; the handlers' guard is
  `slackOn()`, the SSE stream ends within a second of the toggle going off,
  and the avatar/emoji/file proxies refuse.
- CLI: `worktree watcher run` and `worktree jira` skip an off service.
- Creating a worktree from a PR (CLI and the web dialog, both
  `worktreenew.runPR`) reads the PR with the watcher's GitHub token
  (`worktreenew/prfetch.go`, the library's `FetchPRSummaries` with
  `headRefName`) — no `gh` — and is refused with `ErrGitHubWatcherDisabled`
  ("Run `worktree setup`, or enable it in Settings…") while the GitHub
  watcher is off; the web handler applies the live gates to the config it
  passes.

Turning one back on polls straight away (when the loop runs). Polls catch up
from their cursors: Jira and Slack fully; GitHub within its per-poll window
(the last 20 reviews/comments, 10 commits).

**Health.** `GET /api/watchers/health` reports, per service, `enabled` and
`failing` — every polled resource of that service failed its latest poll
(`watcher_resource_poll_status`), which one successful poll clears — with the
newest error. `WatcherAlert` at the top of `ResourceDetailPane` shows "The X
watcher is disabled…" or "X authentication failed…" with a link that opens
Settings on that service (`SettingsProvider` / `useOpenSettings` in
`settings/SettingsContext.tsx`, one modal for the whole app). The Slack pane
doesn't fetch or stream the thread at all while Slack is off.

### Unread mailbox on workspace titles (`cmux_unread.go`, `cmux/unread_prefix.go`)

A cmux workspace whose worktree has unreads gets `📬 ` (`cmux.UnreadPrefix`)
in front of its title, and loses it once nothing is unread. The prefix exists
**only in cmux**:

- **Reconciled, not edge-triggered.** `StartCmuxUnreadSync` (every 5s, started
  in `cmd/ui.go`) compares the wanted state with the titles cmux reports. It
  has to work this way because unread state also changes in other processes
  (`worktree resources mark-read`, agent-handler) that this process never
  hears about. The trade-off: if you delete the 📬 by hand in cmux while
  unreads remain, it comes back on the next pass.
- **"Unread" is exactly `has_unread` from `/api/worktrees`**: any focus or
  related resource, regardless of notification toggles. It uses the same
  `ix.fill` and `resourceHasUnread`.
- **Only the prefix is touched.** A rename happens only when the prefix state
  is wrong, and it rewrites `custom_title` with just the prefix added or
  removed. **Auto-titled workspaces (no `custom_title`) are skipped**:
  prefixing one would set a custom title and freeze cmux's own name.
  Workspaces not open on a registered worktree are never touched.
- **The UI never sees it.** `Workspace.DisplayTitle()` strips the prefix, and
  every title DTO is built from it. `handleCmuxRename` looks up the
  workspace's current title and puts the mailbox back in front of what the
  user typed. Clearing the name still runs `clear-name`, which makes the
  workspace auto-titled, so it loses the mailbox.
- `Server.cmuxTitleMu` serializes the sync pass and the rename handler. Both
  read a title and then write one, and without the lock either could write
  back a title the other had just replaced.
- A title the user writes that starts with `📬 ` can't be told apart from
  one the sync added.

### Sync with cmux (`cmux_focus.go`, `cmux/focus.go`, `CmuxFollower`)

A per-tab mode that keeps the tab and cmux on the same worktree, both ways:
switching workspaces in cmux opens the matching worktree here, and opening a
worktree here switches cmux to its workspace.

**One icon, in `HeaderActions`** (`CmuxSyncButton`), beside refresh, the
watcher logs and Settings. Clicking it turns syncing on and off; hovering
explains what it is doing now. It is yellow while cmux sits on a workspace
with no worktree. Shown while `/api/cmux` says `available`, and also while
syncing is on without it — syncing lives in sessionStorage and survives a
reload, so otherwise there would be no way to turn off something still on.
The mini view leaves it out (`cmuxSync={false}`): the mac window's toolbar
carries that switch a few pixels above.

It replaced a toggle in two headers plus a banner across the top of every
page. The banner cost a row of vertical space everywhere — which the recents
strip made expensive — and the toggle was dropped altogether on a narrow
worktree page, so phones had no control at all. One icon is on every page at
every width and never moves.

**Two-way is not optional.** It was a "Two-way sync" toggle
(`worktree.cmuxTwoWaySync`) until one-way following turned out not to be
useful; the toggle, its hook and its storage key are gone.

- **Source:** `StartCmuxFocusWatch` runs `cmux events --name
  workspace.selected --name window.focused --reconnect` for the server's
  life, restarting it after 5s if it exits. `cmux.ParseFocusEvent` takes the
  workspace ID from the payload (falling back to the top-level field) and
  drops deselections. `window.focused` covers switching between cmux windows.
- **Dedupe + resolve:** the hub publishes only when the focused workspace ID
  changes — `window.focused` fires every time cmux comes forward. The path is
  the first registered worktree (registry order) open in that workspace, via
  `cmux.Match`, or `""`.
- **Fan-out:** every `/api/stream` subscribes; sends never block, so a stalled
  stream just misses a change. `useSSE` hands `cmux_focus` to
  `lib/cmuxFocusBus.ts` (and invalidates `["cmux"]` so "Current" updates).
- **Client:** the toggle's value is sessionStorage
  (`worktree.followCmuxFocus`, `hooks/useFollowCmux.ts`) — following is one
  tab's role, so tabs don't all jump together. `CmuxFollower`, mounted once
  inside the Router, navigates only when following, the path is non-empty and
  differs from the page's worktree. The user's own navigation (back link,
  browser back, the recents strip, a notification, a link to another
  worktree) does **not** turn following off: following is visible (toolbar
  toggle, banner) and being moved is one click to undo, so guessing at intent
  from a navigation cost more than it bought (design spec, "Settled after the
  builder check" item 1). The accepted cost: the next cmux **switch** moves the
  tab on from wherever the user went, and the unsaved-edits prompt fires more
  often. **This changes plain browser tabs too**, which have no strip to get
  back with. Only a switch, though: the focus catch-up below acts on a cmux
  position that *changed*, so regaining window focus never drags the tab back
  to where cmux has been sitting all along — with two-way sync off (the
  default) nothing tells cmux the tab moved, and without that check every
  alt-tab back into the window would undo the user's own navigation, with no
  prompt and no switch, for ever. The follower still tells its own
  navigations apart by recording the path it is about to open, so two-way
  sync does not echo them to cmux.
- **Two-way sync asks cmux fresh.** `selectWorkspaceFor` re-fetches
  `/api/cmux` rather than reading the shared query's cache, which is up to 30s
  stale. Both facts it needs go off inside that window: `selected` says where
  cmux is *now*, so a stale yes skipped the switch whenever cmux had moved on
  since — common once the recents strip makes it easy to return to a worktree
  you were just in — and a workspace opened in the last 30s is not in the
  snapshot at all, which looked identical to the worktree having no workspace.
  Both failed the same silent way: the page moved and cmux stayed put.
- **Turning it on:** the toggle fetches `GET /api/cmux/focused` (the
  workspace `cmux workspace list` reports as selected, resolved the same way)
  and hands it to `CmuxFollower` as an ordinary focus change, so the tab goes
  where cmux already is under the same rules.
- **The tab's own move, sent to cmux:** a move to a worktree page (any
  route, including from the home page) switches cmux to that worktree's
  workspace through `POST /api/cmux/select`. It does nothing when the
  worktree has no workspace or cmux already shows one of them. A move off the
  worktree pages (the home page, to pick the next one) keeps syncing on and
  leaves cmux alone.
- **The guard.** After asking cmux to switch to P, a report naming a worktree
  the tab has just left is ignored until cmux confirms P or
  `TWO_WAY_GUARD_MS` (2000) passes, so cmux's late report of the workspace
  just left cannot drag the tab back; a failed select drops the guard. It
  carries the SET of worktrees left while switches were in flight, since a
  quick A → B → C → D can draw a late report of any of them. Only those are
  ignored: a genuine switch somewhere else inside that window still moves the
  tab. Ignoring every event in the window instead lost real switches, and
  stickily, because the bus records what the listener ignored, so the
  catch-up's change check saw nothing to do either. Not covered, deliberately:
  a stale report of a workspace this tab was never on — the tab bounces there
  and comes back when the switch lands. The guard goes up before the
  workspace lookup, selects run one at a time, and each first checks the tab
  is still on its worktree, so a quick A → B → C sends only C's.
- **No worktree:** the `cmux_focus` message (stream and `/api/cmux/focused`)
  also carries the workspace's `title` (`DisplayTitle`) and `color`
  (`custom_color` or ""), since `/api/cmux` lists only workspaces matching a
  worktree. `lib/cmuxFocusBus.ts` keeps the last message
  (`useLastCmuxFocus`); while it names a workspace with no worktree,
  `CmuxSyncButton` turns yellow and its card reads "Synced with cmux:
  ▍{workspace} has no worktree, staying on ⎇{worktree}." ("staying here."
  off the worktree pages). A page loaded already syncing has seen no
  message, so `CmuxFollower` asks `/focused` once and records the answer with
  `recordCmuxFocus`, which never reaches the follower's own listener, so the
  tab does not move. Recording matters as much as not moving: the catch-up
  acts only on a CHANGED position, and with nothing to compare against the
  first window focus would move the tab anyway, one event later.
- **Open modals:** a switch never pulls the tab out from under a modal.
  `modalOpen()` counts any `aria-modal="true"` element (every Mantine Modal
  and Drawer, nested ones included; never popovers or menus) except the
  follower's own prompt (`data-cmux-follow-prompt`). With one open, the
  prompt asks "Stop following cmux" or "Ignore this switch". Neither
  navigates, so nothing relies on modals closing when the page changes, and
  an ignored switch is never made later: the next cmux switch is handled
  afresh (asking again if a modal is still open). A modal in its ~200ms exit
  transition still counts, which at worst asks once needlessly.
- **Unsaved changes:** components holding typed-but-unsent input register
  through `useUnsavedChanges(isDirty)` (`lib/unsavedChanges.ts`): the Slack
  composer and the add-resource, new-worktree, create-workspace,
  edit-resource-details and delete-worktree modals. Worktree notes don't —
  they save on unmount. The cmux tab's inline rename doesn't either: it
  cancels on blur, so the prompt taking focus would discard it whichever
  button was chosen. With anything registered, a non-dismissable prompt asks
  "Discard and follow" or "Stay and stop following"; it uses `zIndex=1000`
  so it sits above a page modal whose overlay would otherwise eat the clicks.

### The details card's cmux tab (`cmux_tabs.go`, `CmuxPanel`, `PaneDiagram`)

- **Data:** `cmux tree --json --workspace <uuid>` parsed by `cmux.Tree` into a
  layout tree (pane leaves, two-child splits with a ratio) plus panes and
  their tabs. Tab types are open-ended (`terminal`, `browser`, `markdown`, …)
  and browser tabs can have no URL.
- **Addressing:** workspaces by UUID (`workspace:N` is the less stable
  handle); tabs by `surface:N` — `tree` gives tabs no UUID. Inputs are
  regex-checked before any exec: surface/pane refs against `surface:\d+` /
  `pane:\d+`, and the workspace `id` itself against a UUID pattern, in every
  POST handler (rename, color, focus-tab, close-tab, move-tab) before it can
  reach `--workspace <id>` or `workspace select <id>`.
- **Stale guard (close, move):** refs come from a poll up to 5s old, so the
  request carries the tab's type and title as the user saw them and the
  server re-reads the tree first; titles are compared after stripping a
  status glyph at either end (`◐`/`◑` at the start, pi's emoji at the end),
  since agents animate them.
  A mismatch is `{ok:false, stale:true}` and nothing happens; the UI
  refetches and the user retries. A millisecond race remains (no
  compare-and-close in cmux).
- **cmux behaviour to remember:** `close-surface` echoes a ref that is not
  the one it closed — never parse `OK …` output. Reorder/move select the
  moved tab and focus its pane even with `--focus false`, and closing the
  selected tab picks a neighbour — cmux moves the user's selection/focus on
  its own for both. Moving a pane's last tab out closes the pane. Reads can
  lag writes: a `tree` straight after a move once returned the old layout.
  `focus-panel` selects a tab but ALSO switches the user's active workspace
  ~250ms later — it is never used to restore focus, only `focus-tab` (an
  explicit user click) calls it.
- **Focus/selection restore (close, move):** since cmux jumps the selection
  and pane focus on its own, `handleCmuxCloseTab`/`handleCmuxMoveTab` put the
  user's prior state back afterwards: before acting, they record the touched
  panes' selected tabs (close: the closed tab's pane; move: source and
  target) plus the originally focused pane; after acting, they poll `tree`
  (`restorePollInterval`, default 150ms, up to `restorePollTimeout`, default
  1s) until it reflects the change, then restore each pane's recorded
  selection — by ref, or by type + normalised title if the ref changed and
  the match is unique — via an **in-place `reorder-surface`** (selects a tab
  and focuses its pane without switching the active workspace, unlike
  `focus-panel`). The originally focused pane is restored LAST, so it ends up
  the one actually focused. If the tree never reflects the change, or a
  restore reorder fails, the request still answers `{ok:true}` — the
  close/move itself already succeeded.
- **No pinned-tab state:** cmux 0.64 exposes pinning per workspace only.
- **Unread dot:** `tabs[].unread` comes from one `cmux rpc notification.list`
  call per `handleCmuxTree` poll (best-effort — a failure there just leaves
  every tab's `unread` false, never a 5xx), matched to tabs by
  `(workspace_id, surface_ref)`; focusing a tab in cmux is what marks its
  notifications read.
- **UI:** the card's `Tabs` run with `keepMounted={false}` and Notes /
  Environment opt back in, so only `CmuxPanel` unmounts when hidden — ending
  its poll and resetting its "Show N more tabs" expansion. Close is
  optimistic, the same way move is: `useCmuxMove`'s `close`/`move` share one
  in-flight counter (so the 5s poll pauses for either) and one settle delay,
  `CMUX_SETTLE_MS` (1s) — the cache is updated at once via `applyClose`
  (remove the tab; a neighbour stands in for its pane's selection; an emptied
  pane is dropped and its split collapsed) or `applyMove` (the moved tab
  lands unselected, since the server's restore — not cmux's own jump — is
  what the optimistic update is modelling), then cmux's truth is re-read
  after the settle delay on success, or at once on failure/staleness.

#### Tab peek (`GET /api/cmux/peek`, `cmux/peek.go`, `CmuxPeekCard`)

Hovering a tab row opens a card that peeks at the tab without focusing it.
It replaced the row's title/URL tooltip, whose content is now the card's
header.

- **UI:** each `TabRow`'s switch button is the target of a `Popover` driven
  by `useHoverMenu`, instantiated once per `PaneDiagram`: no open delay,
  300ms close delay, at most one card open, and `disabled` while a tab is
  being dragged (which closes any open card). The card is a preview, not
  something to interact with: moving the pointer into it hides it, which —
  since it sits over the rows beneath its own — lets a downward sweep of
  the list peek at each tab in turn. Desktop only — when
  `(hover: none)` matches, no `menuFor` is passed down and no card exists.
  The dropdown is unmounted while closed, so mounting `CmuxPeekCard` is what
  starts `useCmuxPeek`'s fetch. The card opens below the row
  (`bottom-start`, flipped above when there is no room), so it never covers
  the row's close button.
- **Cadence:** terminals refetch every 5s while the card is open and keep
  nothing once it closes. Browser and markdown peeks are cached
  (`staleTime` 60s, `gcTime` 10 min): re-hovering shows the last peek at
  once, and it is retaken in the background — the cached one staying on
  screen — only once it is over 60s old. A failed background retake (say,
  the tab was closed) replaces the cached peek with the error.
- **Route:** the tab's type comes from a fresh `cmux tree`, never the client,
  which also proves the surface is in that workspace (else 404). It is a
  data GET, unlike the cmux tab's POST actions: 400 on a bad id/surface, 503
  when cmux is not running, 502 on a cmux failure — not 200 `ok:false`.
  Every peek command is killed after 10s (`peekTimeout`) and reported as a
  502, so a wedged cmux (a hung webview asked for a screenshot) fails the
  hover instead of hanging it — and cannot hold its surface's screenshot
  lock for every later hover.
- **Per type:**
  - terminal — `read-screen --workspace W --surface S --scrollback --lines 200`
  - browser — `browser --surface S screenshot --out <file>` (~1.3s, ~200KB
    PNG), returned as a `data:image/png;base64,…` URL
  - markdown — `read-selection --json` → `file_path`; the server reads the
    file only if it is absolute, `.md`/`.markdown`, a regular file, and at
    most 512 KiB (the UI is reachable remotely). The checks apply to the
    file actually read: symlinks are resolved first (`notes.md` → a key
    file is refused), and the file is opened once, non-blocking (a FIFO
    cannot hang the request), checked through its own descriptor, and read
    through a limit, so a file swapped or growing mid-read is still refused
  - anything else, or a markdown tab whose path is missing or refused —
    `{unsupported: true}`
- **Screenshot files never outlive their request.** Each goes to its own
  uniquely named file, `$TMPDIR/worktree-cmux-peek/surface-N-*.png` (dir
  0700), removed once read or once cmux fails. Unique names mean overlapping
  screenshots — two hovers, or two `worktree ui` processes sharing the
  directory — never collide, and no per-surface state is kept. At startup
  `worktree ui` removes only files older than a minute (`peekStaleAfter`),
  catching crash leftovers without deleting another running process's
  in-flight screenshot.
- **cmux behaviour to remember (0.65.0):** all three commands work on tabs
  that are not selected and in workspaces that are not focused, and none
  moves focus. `read-screen` refuses non-terminal surfaces ("Surface is not
  a terminal"). `read-selection` returns `file_path` for a markdown surface
  even with no selection — undocumented (the CLI contract mentions it only
  for selections), which is why its absence degrades to `unsupported` rather
  than an error. Nothing else (`tree`, `list-pane-surfaces`,
  `surface-health`) exposes a markdown tab's path: its `url` is null and its
  title is the bare filename.

### Event details modal (`EventDetailsModal.tsx`)

**Action placement.** "Go to comment in diff view", "Mark read" / "Mark unread" and
"Make task" sit on the worktree-chip row, right-aligned (`ml="auto"`), directly under
the resource row's own buttons; chips stay left and the buttons wrap below them on a
narrow modal. An event with no worktrees (an archived resource) gets the buttons on a
row of their own, right-aligned. Nothing follows the body. The row is `data-testid="worktree-row"`.

**Work log editing.** A `task_work_logged` event shows "Edit" among the actions (hidden
when the `editable` prop is false, which the deleted-task fallback uses). It swaps the body
for `WorkLogEditor`: a textarea (4000 max) with Save (Cmd/Ctrl+Enter too), Cancel and
Delete (inline "Delete? Yes / No"). Save calls `editWorkLog(<numeric id from taskEventNumericId>, text)`;
the task detail response carries no event, so the modal patches its own copy (trimmed body,
`edited_at = now`) and shows "(edited)" after the time, as `EventRow` does; the mutation's
invalidation corrects the feeds. Delete closes the modal. Esc cancels the edit only: Mantine's
Modal closes on Escape from a capture-phase window listener that checks `event.target` for
`data-mantine-stop-propagation`, so every focusable control in the editor carries it and the
editor focuses its textarea on mount. The `inTask` prop (modal shown over a task's own modal)
hides "Make task"; every other action stays.

**Description diff.** `jira_description_changed` and `pr_description_changed`
(`DESCRIPTION_DIFF_TYPES`) show a diff in place of the body. `DescriptionChange` fetches
`GET /api/event-text-change?id=` (react-query, `staleTime: Infinity`, no retry on 404) and
renders the lazily loaded `DescriptionDiff` (its own chunk, so `@pierre/diffs` is
fetched only on first open) behind `DiffViewBoundary`. `DescriptionChange` is keyed by
event id so one event's render failure, which the boundary never resets, does not stick
to the next. Unified view, word-level highlights, no syntax highlighting (a name with no
extension keeps pierre on plain text), `maxLineDiffLength` 20000, `\r\n` normalized to
`\n` first. A 404 reads "Diff not available for this edit."; other errors show inline.
The header and actions render while the text loads.

**GitHub comment bodies.** `pr_comment`, `pr_review_comment` and `pr_approved`
(`isGitHubMarkdownBody`, `lib/githubBody.ts`) carry the comment as written: GitHub
Markdown with raw HTML (`<details>`, `<!-- -->`, `<sub>`, tables). The modal renders it
with the lazily loaded `GitHubCommentMarkdown` (its own chunk: rehype-raw brings parse5,
~50 KB gzipped): remark-gfm and remark-breaks (a single newline is a line break, as on
GitHub), then rehype-raw. `NotesMarkdown` always appends rehype-sanitize (default schema,
GitHub's allowlist; ids get `user-content-`) after any rehype plugins it is given, so no
caller can render unsanitized HTML. Images are links (`imagesAsLinks`), except inside a
link (a badge), which keeps the outer link. Every other body stays `pre-wrap` text.
`EventRow`'s clamped preview uses `githubBodyToPlain`: the Markdown is parsed (not
pattern-stripped), raw HTML reduced to its text via an inert `DOMParser` document with
block elements and `<br>` on their own lines, one block per line. Memoized per body, not
per search keystroke.

**Bot marker.** `BotMark` (Tabler `IconRobot` in a `Tooltip`) precedes the title when
`author_type === "bot"`, here, in `EventRow` and in the task modal's event lists. Never
an emoji in the UI; notifications delivered outside it prefix a bot event's title
with "🤖 ".

## Mini view and mac app

A mac app (`internal/macapp`) hosts the `/mini` page in a dropdown hanging from
its status item.
Design: `docs/superpowers/specs/2026-10-29-mac-menu-bar-design.md`.

**The page.** `/mini` is `MiniApp` (`ui/src/MiniApp.tsx`), chosen in `App.tsx`
by `isMiniRoute()` instead of the full app. It mounts `useSSE`,
`useMacUnreadBridge`, `useTooltipLayer`, the providers (settings, task modal)
and `TaskDetailModal`, and deliberately omits `useTabPresence`,
`useUnreadFavicon`, `CmuxFollower` and the banners. `MiniPage` is a header
(the home page's `SearchBar`, `UnreadOnlyToggle`, "Open full UI") over Activity
and Tasks tabs, whose bar carries the active tab's controls (the feed's
`activity.controls`; `TaskListToolbar`), as the home page's does. The toggle
beside the logo swaps the tabs for two independently scrolling columns,
each with its own controls, remembered in `localStorage`
(`lib/miniExpandedPref.ts`). Tasks is
`TaskList`; Activity is `useActivityPanel`
(`components/ActivityPanel.tsx`), the home page's feed extracted so both pages
share it. `select: "route"` (home) opens an event's worktree, `"details"`
(mini) opens `EventDetailsModal`; in both a task event's row opens its task in
place, on its Activity tab with the event's details on top (`open(id, { event
})`; see "Task detail modal"). The details modal's
worktree chips leave for the full UI. The search is the home page's too:
`useSearchQuery`'s `?q=` (which stays on /mini), `buildSuggestions`, `/` to
focus, and `SearchContext` so `TaskList` filters by it. Its suggestions use
`SearchBar`'s `fillWindow`: fixed below the bar, out to the window's edges and
bottom, since the dropdown is too small for the usual box. A worktree or resource
suggestion navigates to the full UI, which `useMiniLocation` opens outside; an
event or task opens in place. Esc runs the page's `clearAll` (search, Unreads
only, feed filters); with nothing to clear it goes from the Tasks tab back to
Activity, and from there it asks the app to close the dropdown (`close`). The
status item's right-click menu has "Close dropdown on Esc" (on by default,
`closeDropdownOnEsc` in the app's `UserDefaults`); off, the app ignores `close`
and only a click away or the menu bar icon closes the dropdown.
Nothing else lets Esc close it. An Esc that reaches the app arrives as the
panel's `cancelOperation:` — directly when the web view doesn't have focus, and
from WebKit after the page is done with one it didn't `preventDefault` — and
the app closes the dropdown on it only while the offline view shows, which has
nothing of its own to spend an Esc on, and only while the setting is on.
`MiniPage` mounts `useUnreadOnlyHotkey`, and the app makes the web view
first responder when the dropdown opens, so U, R and / work without a click.
The web view counts as hidden whenever the dropdown is closed, so
`streamsPauseWhenHidden` is false under the mac bridge: the page keeps
`/api/stream` open, and with it the icon's unread state. The app's web view
has its own connections, so the browser's six-per-host limit the pause
protects does not apply.

**Unread backstop.** The page's stream is the instant path to the icon. As a
backstop for a stream that stalls while hidden, `UnreadWatch.swift` runs
`worktree unread --json` every 15s (10s timeout; the CLI is found by path,
`/usr/local/bin` first, since launchd gives the app a bare PATH). The command
is `Server.AppUnread` (`unread_summary.go`): `unreadBadge`'s fold over
`/api/worktrees`, through the same `worktreeUnreadTotals` the handler uses,
read straight from the DB with no session. Whichever source reported last
sets the icon (`lastUnread`); a CLI report moves it only while it shows a
connected state. The app sets `NSAppSleepDisabled`, so App Nap does not
stretch either path while nothing of it is on screen.

**Dropdown sizes.** The app remembers one size per mode, collapsed and
expanded, in its defaults (`DropdownView`, `DropdownSize` in `ResizeGrip.swift`),
each its default until the grip is dragged there; a drag saves only the mode
showing. The defaults are 600×800 collapsed and 1200×800 expanded; the minimum
is 420×480, or 840×480 expanded. Collapsed keeps the keys from when there was
one size, and the app drops the task and event keys it once kept. While a task
is open (the `view` message's `taskOpen`), the dropdown is no narrower than
`taskMinWidth` (768, the page's `sm` breakpoint), so the task's sidebar sits
beside its content; closing the task returns to the saved size, and a drag
while it is open saves to the mode (the grip's minimum then being 768 wide).
An event's details never resize the dropdown. Double-clicking the grip resets
the mode showing, and the menu's "Reset dropdown to default size" resets both.
A size too big for the screen is shrunk to fit without touching what is saved,
and is re-applied each time the dropdown opens, so it comes back on a bigger
screen. The task modal skips its transition when its open widens the
dropdown (`useTaskOpenResizesDropdown`: under the bridge, narrower than 768
at the open), and the close that ends that open, since a transition on top
of a resize looks bad; opened in a dropdown already wide enough, as expanded
always is, it keeps its transition.

**Windowed details.** On `/mini`, the task and event modals fill the viewport
only below `MINI_WINDOWED_MODAL_MIN_WIDTH` (840, expanded's minimum, and room
for the task's `xl` modal with margins; `useMiniModalFullScreen`). From there
up, so always in expanded and in a widened collapsed dropdown, they open as
ordinary centred modals.

**Open in full UI.** Both details modals show `OpenInFullUiButton` beside their
close button on `/mini` only, linking to the full UI (`lib/fullUiLink.ts`): over
the first worktree's page, or the home page with none. A task uses `?task=`. An
event uses `?event=<id>`, which `useEventFromUrl` resolves through `GET /api/event`
and drops at once; history state (`lib/openEvent.ts`) can't cross from the app's
web view to the browser. A Slack message goes to its place in the thread, as
arriving from the home page does.

**Modifier clicks on rows.** `useModifierOpen` (`hooks/useModifierOpen.tsx`)
gives clickable `EventRow`s and `TaskRow`s two extra clicks. Cmd+click, on
`/mini` only, goes straight to the same `fullUiLink` URL via `openFullUi`
without opening the modal. Shift+click, in both UIs, switches cmux
(`api.cmuxSelect`) to the first workspace matching the event's `worktree_paths`
or the task's `taskWorktreePaths`, in order; with cmux unavailable or no
match, it is a plain click. The full UI also skips it when that workspace is
already cmux's selected one, since the full UI is most likely open inside it;
`/mini` keeps it, because switching brings cmux to the front. The row's tooltip lists whichever apply beneath its
main line. A task row's tooltip covers the whole row, placed like an event
row's (above, left-aligned, no delay), and is shown only when it has something
to say (a cut-off title, or a modifier hint).

**Staying inside /mini.** The router uses `useMiniLocation`
(`lib/miniMode.ts`): navigation to `/mini` itself (the task modal's `?task=`)
happens in place, anything else calls `openFullUi`, which posts `open` to the
app (a steer) or, outside the app, `window.open`. So `/mini` also works
in an ordinary browser tab. The hook's returned tuple and `navigate` are
referentially stable because the task modal lists `navigate` in effect deps.
The app additionally sends link-activated navigations away from `/mini` to the
browser natively.

**The stream omits `tab` on /mini** (`streamUrl` in `hooks/useSSE.ts`). The
server registers a notification tab whenever `/api/stream` carries `tab`
(`internal/webui/stream.go`), and the dropdown's web view has no notification
API, so skipping `useTabPresence` alone would not be enough.

**Bridge** (`lib/macBridge.ts`, `window.webkit.messageHandlers.worktree`;
`postToMac` is a no-op without it and never throws):

| Message | Sent by | Effect in the app |
|---|---|---|
| `unread {unread, count}` | `useMacUnreadBridge`, from `unreadBadge(useWorktrees().data)` | starts/stops the blue blink |
| `open {url}` | `openFullUi` (`lib/miniMode.ts`) | "take me to the full UI": steers the front window there (see "Steering"). A URL **not** on the server origin goes to the browser instead |
| `ready` | `MiniPage` on mount | clears the disconnected / needs-login icon |
| `login` | `LoginPage` | needs-login icon |
| `unreachable` | `ServerUnreachable` | disconnected icon, and starts `ServerWatch` (see "Taking back `unreachable`") |
| `view {view, taskOpen}` | `useMacDropdownView`: `collapsed` or `expanded`, and whether a task is open | moves the dropdown to that mode's size, at least 768 wide while a task is open (see "Dropdown sizes") |
| `close` | `MiniPage`'s `SearchBar` `onEscapeIdle`: Esc with no modal, menu or suggestions open and nothing to clear | closes the panel, unless "Close dropdown on Esc" is off |
| `cmuxSteered` | `CmuxFollower`'s `go`, i.e. a navigation cmux drove | raises the sending window **without focus**, unless "Raise window on cmux sync" is off (see "Follow cmux lives in the toolbar") |

**Messages are routed per web view.** The same `worktree` handler name is
registered on the dropdown's web view and on every full window's, so
`AppDelegate.userContentController` dispatches on `message.webView` identity
(against the dropdown's own web view):

- **The dropdown's page only** — `view`, `close`, `unread`, `ready`. They size
  the dropdown and move the status icon, and a window must be able to do
  neither, so they are dropped from any other web view.
- **Any web view** — `login` and `unreachable`. They are true statements about
  the one shared server, and the full app renders both screens (`App.tsx` posts
  `unreachable`, `LoginPage.tsx` posts `login`), so a window noticing the
  server is down is news the icon should carry. Accepting them is deliberate.
- **Any web view** — `open`. Either surface may ask for the full UI.
- **A full window's page only** — `cmuxFollow` and `cmuxSteered`, both resolved
  through `windows.window(for:)`, which answers nil for the dropdown's web view
  and for a window closed between the post and the handling: then the app does
  nothing rather than act on another window. Syncing is a window property and
  the dropdown has none, so it sends neither.

When a load fails at the network level there is no page to count down, so
the app shows its own native view (`OfflineView`), with no countdown. It loads
a blank page first: a failed load leaves the previous page in place with its
scripts running, and their retries would keep failing behind the view. Then
`ServerWatch` asks the server directly every 2s, and its first HTTP answer of
any kind reloads the last /mini URL. The countdown belongs to the web UI's own
`ServerUnreachable` screen (`RELOAD_AFTER_SECONDS = 6`, `App.tsx`), which
shows first when a loaded page loses the server.

**Taking back `unreachable`.** That countdown is the page's, and the
dropdown's page runs in a web view inside a closed panel — which WebKit
throttles and may suspend outright, so the countdown can simply stop. Nothing
else used to clear a `.disconnected` icon: `ServerWatch` ran only behind the
native offline view, and a `UnreadWatch` report is refused while the icon
shows offline or needs-login (the CLI reads the database and says nothing
about either). The icon therefore stayed crossed out, with a dead stream
behind it, until somebody opened the dropdown.

So `AppDelegate` now records that the dropdown's page said it
(`pageUnreachable`, set and cleared only for that web view; a window's
`unreachable` still moves the icon, but a window is not the dropdown's page
and has its own offline view to start the watch). A one-shot timer gives the
page `unreachableGrace` (10s, comfortably past its own
`RELOAD_AFTER_SECONDS`) to reload itself; a page that is merely wrong does,
and `unread`, `ready` or a dropdown `login` clears the flag before the timer
fires. Only a page that has stopped running JS at all gets further, and then
the timer starts `ServerWatch`. Its first HTTP answer of any kind reloads
`/mini` from the app side — which is also what wakes a suspended web view —
and takes the icon back to `lastUnread`'s state, since a server that answers
is not unreachable however the icon came by it; the reloaded page says so
again for itself a moment later. The grace is what keeps this from turning a
page that genuinely cannot reach the server into a 2s app-driven reload loop.

**`?settings` deep link.** `SettingsProvider` opens the Settings modal when the
page loads with `?settings` (optionally `?settings=<tab>`), then strips the
parameter. The app's "Settings" opens `/?settings` in a full window.

**Switch-cmux buttons.** Hover cards that show a cmux workspace (colour bar and
name) carry `CmuxSwitchButton` (`components/CmuxSwitchButton.tsx`), which calls
`api.cmuxSelect` through the shared `useCmuxSelect` hook and invalidates
`["cmux"]`. This is independent of the app and applies in the full UI too; it
appears only when cmux is available and enabled.

**The dropdown's host.** `DropdownPanel.swift` is an `NSPanel` with
`styleMask: [.nonactivatingPanel, .borderless]`, `canBecomeKey` overridden to
true (a borderless window declines key status otherwise) and
`hidesOnDeactivate` off. It opens with `orderFront` + `makeKey()`, and the app
**never calls `NSApp.activate`**: a nonactivating panel takes key input — the
search field, the `U`, `R` and `/` hotkeys, every text field in the task
modal — while the app itself stays inactive, so opening the dropdown brings
nothing else the app owns forward. The popout look is drawn, not inherited
from a titlebar: the content view is an `NSVisualEffectView` (`material = .popover`,
`blendingMode = .behindWindow`, `state = .active`) with a 10pt corner radius
clipping the web view, over a clear, non-opaque window with a shadow at
`.popUpMenu` level. The panel owns its placement, sizing and dismissal. It
hangs centred under the status item's screen rect, 4pt below it and
clamped to that screen's visible frame; `contentSize` re-places it as well as
resizing it, so it stays centred on the icon and the grip's drag arithmetic
still converges; and it dismisses itself on a click in any other window (a
global event monitor for other apps, a local one for this app's, which skips
the status item's live window so that click stays the toggle's) or on resigning
key, which covers Cmd-Tab. The toggle itself does not depend on either
dismissal losing the race to the status button's mouse-up action: it reads
`justClosed` (a consume-once 250ms stamp the panel sets as it closes) as well
as `isShown`, so a click on the icon closes an open dropdown whether or not
that same click already closed it. `collectionBehavior` is `[.moveToActiveSpace,
.fullScreenAuxiliary]`, so it opens on whichever space is in front, a
full-screen app's included.

**The app** (`internal/macapp`, Swift in `app/`, embedded with `go:embed`) is
an AppKit app that launches with the accessory policy at login and with the
regular one when launched by hand (see "Activation policy" under "Full
window"): `NSStatusItem` +
`DropdownPanel` + `WKWebView`
loading `macapp.ServerURL` (`http://127.0.0.1:8475`, fixed). The web view stays
loaded while the dropdown is closed so the icon keeps current. The dropdown has
no resize handle of its own, so `ResizeGrip.swift` draws one in its
bottom-right corner; each mode's size is kept in the app's `UserDefaults`
(see "Dropdown sizes"). `Build` /
`BuildWithURL` compile the Swift files with `swiftc` into a staging bundle and
swap it in, so a failed build leaves the old app. `SourceHash` (over the
embedded files) is stored in the bundle's `Info.plist` as `WorktreeSourceHash`;
`worktree setup` (`internal/setup/macapp.go`) rebuilds only when it differs.
`LaunchAgentPlist` and `app/LoginItem.swift` write the same bytes (a test keeps
them equal); the plist's existence is the only record of "Open at login".
`make macapp` builds a development bundle into `bin/` (`devbuild`, with `-url`
and `-out`) pointing at a dev server.

**Full window.** The app also owns full-UI windows: `FullWindow.swift`
(`NSWindowController` + `WKWebView` + an `NSToolbar` of Back, Forward, Reload
and Open in browser) and `WindowManager.swift`, which holds them in
most-recently-focused order. The point of the app owning them is that an
"Open in full UI" can be **steered** into the window Mike already has instead
of spawning another near-identical browser tab.

- **The data store is the default (persistent) one** —
  `WKWebViewConfiguration()`'s, the same store the dropdown uses, under
  `~/Library/WebKit/<bundle id>`. That is what shares the login cookie, so a
  window never asks to log in again. A non-persistent store compiles and fails
  only at runtime, with exactly that prompt.
- **The `worktree` script message handler is registered on a window's web view
  too**, which is what makes `hasMacBridge()` true in the full app. One
  consequence is reached indirectly and is deliberate: `streamsPauseWhenHidden`
  (`ui/src/lib/backgroundStreams.ts`) returns false under the bridge, so a
  window's `/api/stream` and thread streams **stay open while it is hidden or
  minimised**. A minimised follow-cmux window therefore keeps following and its
  unread state stays current. The six-connections-per-host limit those pauses
  protect against is a browser's; a `WKWebView` has its own connections.
  `ui/src/lib/backgroundStreams.test.ts` pins it.
- **Navigation policy is the inverse of the dropdown's**, which pins it to
  `/mini`: same-origin is allowed (this is the full app; it navigates), other
  `http`/`https`/`mailto` go to `NSWorkspace` and are cancelled, and anything
  else is cancelled. `createWebViewWith` (a `target=_blank`) opens a
  server-origin URL in **another app window** and anything external in the
  browser.
- **Back/forward enablement** comes from `canGoBack`/`canGoForward`, refreshed
  by KVO *and* again after every navigation delegate callback and every steer.
  The spike proved `pushState` entries reach `WKWebView.backForwardList` but
  **not** that KVO fires for them, so the toolbar never depends on KVO alone.
  Walking a pushState entry (and steering in place) is a same-document
  navigation that fires no delegate callback either, so those paths refresh
  again 150ms later (`refreshChromeSoon`). The two items set
  `autovalidates = false` and are enabled explicitly.
- **Chrome layout.** The four controls (back, forward, reload, open in
  browser) sit at the **leading** edge, and the window title is drawn as a
  **centred** toolbar item instead of by AppKit: in `.unified` style AppKit
  puts `window.title` at the leading edge and pushes the items right of it, so
  `titleVisibility` is `.hidden` and `titleItem` puts the text back in the
  middle, Safari-style. `window.title` is still set from the page's `<title>`
  because the Window menu lists windows by it — only the chrome's copy is
  hidden. The centred item truncates in the **middle** (a worktree page's title
  ends in the part that distinguishes it) and takes a high visibility priority,
  so a narrow window overflows a control into the chevron rather than dropping
  the title.
- **Follow cmux lives in the toolbar** (trailing edge), because following is a
  property of the *window* and each window is one page. The **page owns the
  state**: it is in `sessionStorage` (`useFollowCmux`), which the app cannot
  read, and sessionStorage is per document — which is per window, exactly the
  granularity following is defined at. So `useMacFollowBridge`
  (`ui/src/hooks/useMacFollowBridge.ts`) posts `cmuxFollow`
  `{available, following}` on mount **and** on every change, and installs
  `window.__worktreeSetFollowCmux(on)` for the toolbar to call. The installed
  setter is `startFollowCmux` (`ui/src/hooks/useFollowCmux.ts`), the very
  function `CmuxSyncButton`'s click calls, so turning syncing on from the
  toolbar also asks cmux where it is and hands that to `CmuxFollower` as an
  ordinary focus change — the toolbar once set the flag alone, which left the
  window syncing but parked until cmux's next workspace switch. Reporting on
  mount matters: the app's copy is a cache, and a window reloaded by ⌘R or by
  recovering from the offline view would otherwise leave the toggle asserting
  the old value. `AppDelegate` routes `cmuxFollow` to the **sending** window
  (`windows.window(for:)`); the dropdown never sends it. The toolbar item is a
  push-on/push-off `NSButton` because `NSToolbarItem` carries no on/off state,
  and it is **hidden rather than disabled** when cmux is unavailable, as the
  page's own icon is — a greyed control invites a hunt for why. The toggle
  calls the setter through a feature-detected `evaluateJavaScript`, since a
  window on the login or offline screen has no hook.
  **A cmux-driven steer surfaces the window.** `CmuxFollower`'s `go` posts
  `cmuxSteered` (see the bridge table), and the app answers with
  `FullWindow.surface()`, which is `orderFrontRegardless()` and nothing
  else. No `NSApp.activate`, no `makeKey`, no `deminiaturize` — the switch
  came from the terminal, so the window comes forward and the typing stays
  where it is. That is why it is a method of its own next to `raise()`, which
  notification clicks and "Open full UI" use and which *does* activate: a
  steer that should take focus must not turn into one that does not by a flag
  flip. Two cases are left where they are, for one reason — waiting beats
  yanking: a window on another Space stays there (raising without activating
  cannot switch Spaces), and a **minimised** window stays in the Dock, because
  `deminiaturize` makes a window key and so would swallow the next keystroke.
  Its page has still moved, so it shows the steered worktree when the user
  comes back to it. `TestSurfaceNeverTakesFocus` (`internal/macapp`) pins
  that: it reads `surface()` out of the Swift and fails if a focus-taking
  call appears in it, which is the only check available with no Swift test
  harness in the repo. The
  status item's right-click menu has "Raise window on cmux sync" (on by
  default, `raiseOnCmuxSync` in the app's `UserDefaults`); off, the app
  ignores `cmuxSteered` and the window steers where it sits. The page posts
  it from `go` and nowhere else, which is what keeps it to cmux's switches:
  the user's own navigation drives cmux through the location effect and never
  calls `go`, so the window never rises under their own click. Nothing about
  a browser tab changes — a tab cannot raise its own window.
  The reverse — cmux coming to the front when the *page* drives the switch —
  is upstream's: `cmux workspace select` takes no focus flag, unlike
  `cmux open` and `new-workspace`, which have `--focus`/`--no-focus`, so a
  fix means a `--no-focus` on `select-workspace` in cmux itself.
  The page's `CmuxSyncButton` is shown under the bridge too, unlike the
  toggle and banner it replaced: both read the same sessionStorage flag and
  the bridge keeps the toolbar in step, so they cannot disagree, and the icon
  carries the yellow no-worktree state, which a toolbar cannot say. It also
  stays while cmux is away, where the toolbar item hides — so syncing can
  always be turned off. Nothing about a browser tab changes.
- **A missed cmux switch is caught up on focus.** A sleeping browser tab and an
  unfocused window hear no `cmux_focus` event, so a following window could sit
  silently on the wrong worktree. `CmuxFollower` asks cmux where it is when the
  document regains focus (debounced, `CATCH_UP_DEBOUNCE_MS`) and feeds the
  answer in through `emitCmuxFocus`, so every rule a live event gets applies:
  the guard window, the no-op when already there, and the prompts over
  unsaved edits or an open modal. Deliberately **not** on mount — moving a
  freshly loaded page would yank a deep link away from where it was pointed,
  which is why `CmuxFollower`'s own load-time check records cmux's position
  without moving. It also acts **only on a position — workspace AND worktree
  — that differs from the last one this window heard** (`lastCmuxFocus`,
  written by a live event, by turning syncing on, by that load-time check and
  by a catch-up that acted). A missed switch is a change; the same answer
  again is not, and acting on it would be a loop rather than a catch-up: every
  window focus would drag the tab back to where cmux has been sitting all
  along, with no switch and no prompt. Syncing is two-way, so the tab's own
  move usually tells cmux and the two do not drift — usually, not always: a
  worktree with no workspace is nothing to switch to, and a refused switch
  leaves cmux where it was. The id alone is not the position either: a
  workspace keeps its id while the worktree it matches changes under it, and
  that is a switch to catch up on.
- **MRU order comes from `NSWindow.didBecomeKeyNotification`**, which the
  manager observes, not from creation order: `front` is the window Mike last
  used and is the steer target. Closing one drops it from the list.
- **Steering** (`WindowManager.steer(toPath:)`) is the point of the app owning
  windows: it takes the MRU head to a server-relative path **in place**, so the
  React app, its `/api/stream` connection and its follow-cmux state all
  survive. With no window open it opens one on that URL.
  - The page side is `window.__worktreeNavigate(path)`, installed by
    `useMacNavigateHook` inside the Router in the **full** app only (never
    `MiniApp`) and **deleted** on unmount. It navigates through the router's
    navigate — a `pushState`, which keeps the `home=` param and whose entry
    lands in `WKWebView.backForwardList`, so the window's Back and Forward
    cover a steer exactly as they cover a click. It returns true when the
    window ends up at `path` (it navigated, or was already there) and false
    when it raised its own prompt instead (see "A steer never destroys work"
    below).
  - **The hook is feature-detected, never inferred from the load state.**
    `FullWindow.navigate(toPath:completion:)` evaluates one script that probes
    `typeof window.__worktreeNavigate === "function"` **and** calls it, in a
    single round trip — two would leave a gap in which the page could reload
    out from under the answer. "Has finished loading the server origin" is also
    true of the login page and of a window whose `OfflineView` is up over a
    blanked web view (`LoginPage` and `ServerUnreachable` sit above `FullApp`
    in `App.tsx`), and neither has the hook, so a steer aimed at the load state
    would be silently swallowed there.
  - The result is **three-valued** on purpose, so the page's "I am asking the
    user" can never be read as "I could not steer": `navigated` (refresh the
    toolbar; a same-document navigation fires no delegate callback),
    `prompted` (**do nothing** — the steer is dropped, not queued and never
    turned into a load, which would destroy the very work the prompt guards),
    `noHook` (`webView.load` the URL, which covers a booting, logged-out or
    offline window — each lands on the steered URL once it recovers). A JS
    error, or no page at all, answers nil and counts as `noHook`.
  - **The target is raised** — deminiaturized and `makeKeyAndOrderFront`,
    before the navigate, since the page may answer with a prompt and a prompt
    down in the Dock is no prompt. A steer is an explicit action and must land
    visibly, so the MRU list is **never** filtered by visibility or Space: a
    minimised window is still the window Mike last used, and a steer that
    appeared to do nothing would be worse than a Space switch.
  - Who steers: the status item's "Open full UI" (`/`) and "Settings"
    (`/?settings`), and the `open` bridge message — whose URL the app
    **re-checks against the server origin**, because the message is a
    general-purpose channel and a future caller must not be able to put a
    third-party URL inside an app window; anything else goes to `NSWorkspace`.
    A server-origin `target=_blank` opens a new window instead, which is the
    natural answer there.
- **A steer never destroys work.** The navigate hook checks
  `hasUnsavedChanges()` and `modalOpen()` (shared with `CmuxFollower`) before
  navigating, and otherwise renders its own prompt offering to go anyway or
  stay put. Declining leaves the window exactly where it was and, unlike the
  follower's prompt, touches no setting.
- **Activation policy, and which launch it came from.** The app is
  `LSUIElement`, so it *can* run dockless, but whether it does depends on how
  it started. The LaunchAgent passes **`--at-login`**
  (`macapp.AtLoginArg`, emitted by both `LaunchAgentPlist` and
  `app/LoginItem.swift`, which must keep writing identical bytes); nothing
  else does. `main.swift` reads it before `app.run()`:
  - **At login** (`--at-login` present): `.accessory`, no window, no Dock
    icon, no app menu — just the status item. A login start must be silent.
  - **By hand** (Finder, Spotlight, `open`): `.regular` from the start, and
    `applicationDidFinishLaunching` opens one window. A launch the user asked
    for that put nothing on screen would look like it had failed. The policy
    is set in `main.swift` rather than left to the first window so the icon is
    in the Dock immediately instead of flicking in behind the window.
  - **The Dock icon, once earned, stays for the session.**
    `WindowManager.applyActivationPolicy` sets `.regular` on the first window
    and then **never lowers it again** — `hasShownWindow` is one-way, so
    closing the last window leaves the app `.regular` with no window open.
    This reverses the earlier behaviour (which returned to `.accessory`) and
    is the whole point: the Dock icon is what the user clicks to get a window
    back, and an icon that vanished with the last window would leave nothing
    to click. An instance that has *never* shown a window — the login case —
    is still never `.regular`, so launch-at-login is as dockless as it ever
    was. Only quitting resets this; it is per-process state.
  - **A Dock click is answered** by
    `applicationShouldHandleReopen(_:hasVisibleWindows:)`: it raises the MRU
    front window, or opens one when there is none. It consults
    `WindowManager.front`, not `hasVisibleWindows`, because a minimised window
    must be deminiaturized rather than duplicated and the dropdown panel must
    not count as a window. The same handler covers launching the app again
    while it is already running, which macOS delivers as a reopen.
  - Changing the policy at runtime is supported for an `LSUIElement` app; it
    is the documented way to launch dockless and show a window later.
  - The app does **not** quit with its last window
    (`applicationShouldTerminateAfterLastWindowClosed` is false): the status
    item is still its centre.
  - **Installed LaunchAgents written before `--at-login` existed** do not pass
    it, so a login start from a stale plist looks manual and will open a
    window. `refreshLaunchAgent` rewrites an existing plist whenever its bytes
    differ (on both the keep and the rebuild path, never creating one), so the
    next `worktree setup` fixes it, and launchd reads the new arguments at the
    login after that.
- **Raising a window may activate the app; opening the dropdown may not.**
  `WindowManager` calls `NSApp.activate(ignoringOtherApps:)` when it opens or
  steers a window, because an explicit action must land visibly. That call
  appears nowhere on the dropdown's path (see "The dropdown's host").
- **Geometry.** The first window carries `setFrameAutosaveName`
  (`WorktreeFullWindow`), so its size and position persist; later ones
  `cascadeTopLeft` from the front one.
- **Offline.** A window reuses `OfflineView` exactly as the dropdown does,
  blanking the web view first so the dead page's retries stop. There is one
  `ServerWatch`, owned by `AppDelegate`: any surface that loses the server
  starts it, its single `onUp` fans out to the dropdown *and* every window
  (each reloading where it was), and it stops only once no surface is offline.
- **The app menu is built in code** (`AppMenu.swift`), because there is no nib
  and so no menu at all otherwise — without one, a window answers to neither
  ⌘C/⌘V/⌘A nor ⌘W, and not even ⌘Q. App (About, Quit), File (New Window ⌘N,
  Close Window ⌘W), Edit (Undo/Redo/Cut/Copy/Paste/Select All), View (Reload
  ⌘R, Back ⌘[, Forward ⌘], Zoom In ⌘+, Zoom Out ⌘-, Actual Size ⌘0) and
  Window. The Edit items use the **standard first-responder selectors with a
  nil target**, so AppKit routes them into the web view; hand-rolling copy and
  paste breaks text fields subtly. View's Reload, Back and Forward act on
  `WindowManager.front` and `validateMenuItem` turns them off with no window
  open or no history to walk; its zoom items act on every surface at once and
  so are never disabled. It is installed once at launch; the
  menu bar only shows while the app is `.regular`.
- **Page zoom** (`Zoom.swift`) works as it does in a browser: ⌘+ zooms in, ⌘-
  out, ⌘0 back to actual size, stepping through fixed stops from 0.5 to 3.0.
  There is **one level for every surface** — the dropdown and all windows move
  together and a window opened later starts there — persisted as `pageZoom` in
  the app's `UserDefaults`. Every surface's web view is a `ZoomingWebView`,
  which applies the level on creation and on the `PageZoom.changed`
  notification. It also **takes the shortcuts itself**, in
  `performKeyEquivalent`, which is what makes the plain ⌘= spelling work: a
  hidden `NSMenuItem` takes part in no command-key matching, so the second
  spelling could not be a hidden item beside the ⌘+ one. The View menu items
  stay for discoverability and for when no web view is first responder; only
  one of the two paths sees a given event, so a keypress never zooms twice.
  Shift is ignored (⌘+ *is* ⌘⇧= on most layouts), and both characters of each
  key are matched (`=`/`+`, `-`/`_`), which also covers the numeric keypad.
- **The status item's menu** opens the full UI in the front window ("Open full
  UI"), makes another ("New window"), and opens Settings in a window
  ("Settings" — it was "More settings in web UI", which stopped being true).

**Native notifications.** A `WKWebView` has **no `Notification` API**, so without
this a window could not replace the pinned browser tab: it would ack
`shown: false` for every notification, and clicking one to land in the window
— the headline use case — would presuppose a notification that never arrived
there. `Notifications.swift` delivers them through
`UNUserNotificationCenter` instead.

- **It rides the existing delivery path**, rather than adding a second one.
  The server still pushes one `notification` SSE event to one chosen tab and
  waits for `api.tabAck({ notification_id, shown })`, falling through to the
  next candidate — another tab, or cmux — on a false ack
  (`internal/webui/tabs.go`, "Notifications"). Only the *showing* changes.
- **The channel is a second script message handler, `worktreeAsk`**, a
  `WKScriptMessageHandlerWithReply`, because the page needs an answer and a
  one-way `postMessage` cannot give one. The page side is `askMac`
  (`ui/src/lib/macBridge.ts`), whose reply is the **bare JSON value**; it
  resolves `undefined` when there is no bridge or the call fails, which every
  caller reads as "the app could not answer". So `showBrowserNotification` is
  a `Promise<boolean>`, and a surface with no handler registered acks
  `shown: false` — the designed denial path, not a failure. Three asks:
  `notify` (carries the `NotificationMsg`), `notifyPermission`
  (`"granted"`/`"denied"`/`"default"`) and `notifyRequest`, which the page
  sends only when permission is `"default"`.
- **The handler is registered on every surface** — the dropdown's web view
  (`AppDelegate`) and each window's (`FullWindow`). The dropdown is
  deliberately **not** a notification candidate (`MiniApp` has no
  `useTabPresence`, so the server never offers it one), but it gets the
  handler anyway so the Notifications settings panel can read the app's
  authorization wherever it renders. Unlike the one-way `worktree` messages,
  the asks are **not** routed on which web view sent them (see "Messages are
  routed per web view"): they ask the app to act for whichever page asked,
  and the asking view is carried through so a click comes back to it.
- **Claiming must mean delivering.** A false ack costs nothing — the server
  finds another surface. A false *true* loses the notification outright,
  because the server stops looking. So `notify` replies true only after
  `UNUserNotificationCenter.add` has accepted the request, and
  `willPresent` returns `[.banner, .list, .sound]` so a notification that
  arrives while the app is **active** still shows a banner rather than going
  silently to Notification Center — the app is active often, since its own
  windows are what Mike works in.
- **Authorization is requested lazily, on the first attempt**, not at launch:
  no permission prompt for a feature a given session may not use. An
  undecided first attempt puts the prompt up but answers **false** without
  waiting for it. Either reason alone settles that: the server gives a tab 5s
  to ack (`tabRegistry.ackTimeout`) and a prompt outlasts it, and once the
  server had moved on, showing it here too would duplicate it. False is also
  simply true — nothing was delivered. One request per run, so a burst cannot
  queue one each.
- **The page's `tag` is the request identifier.** A browser `Notification`
  tag *replaces* the earlier notification with the same tag; UN replaces by
  request identifier, so the tag is the identifier (and the
  `threadIdentifier`, which groups them). An untagged notification collapses
  with nothing and takes its own id, which the server generates per offer.
- **Clicks route back into the page, not the app.**
  `openNotificationTarget` (`ui/src/lib/browserNotify.ts`) merges URL params
  carefully — a resource notification must not close an open task modal, a
  task notification must not drop the selected resource — and **none of that
  is reimplemented in Swift**. The app carries the notification id in the
  request's `userInfo`, and on click hands it to the page that asked through
  `window.__worktreeNotificationClicked?.(id)`, which `useSSE` installs; the
  page keeps its own id → message map (1h TTL, 100 entries) and opens the
  target itself. The hook returns **void**, so the app cannot tell a handled
  click from one whose id the page has dropped, and that is fine: an unknown
  or expired id is a documented no-op.
  - The app keeps the same map, weakly, to find the **originating** window,
    and raises it first (deminiaturize, `showWindow`, and the app forward with
    it — a click is as explicit an action as a steer). If that view has gone,
    or the id predates this run of the app, the **front** window gets the
    click instead: its map will not know the id, but bringing the window Mike
    last used forward beats a click that does nothing. With no window open the
    app does **not** open one — it has no idea what the notification was
    about. A click from the dropdown's own page needs no raise: its router
    turns any target outside `/mini` into an `open`, which steers a window.
- **Gotcha: a `make macapp` build in `bin/` cannot show notifications at
  all**, and it is where the bundle lives that decides that, not the code.
  The spike (2026-12-07) ran the *identical* ad-hoc-signed bundle from
  `/private/tmp` and it failed instantly with `UNErrorDomain Code=1`,
  "Notifications are not allowed for this application", and **no prompt**;
  copying it to `~/Applications` and registering it with `lsregister` was what
  produced a real permission prompt. So `worktree setup` runs
  `lsregister -f` on the bundle after every build (`registerMacApp` in
  `internal/setup/macapp.go`; a failure only warns), and `devbuild` prints
  that its build cannot show notifications. Check notifications **only**
  against an app `worktree setup` installed into `~/Applications`.
- **Gotcha: the authorization prompt comes back when the signature changes.**
  Distribution stays ad-hoc-signed — no certificate, no notarization, Mike's
  call. macOS keys notification authorization to the signing identity, and an
  ad-hoc signature's designated requirement is pinned to the binary's
  `cdhash`, which moves on every rebuild. `worktree setup` rebuilds whenever
  `SourceHash` moves, which is many `make install` runs, so the real
  frequency may be **per rebuild** rather than per install; it was not
  measured. Mike accepted prompting "once per new install". If it nags more
  than he expects, the fix is a stable signing identity (a self-signed
  certificate at minimum), not a change here. This is a second reason
  `macapp.BundleID` must never change: doing so resets the authorization by
  definition. `build.go` ad-hoc signs with the bundle ID as the signing
  identifier for the same reason (`swiftc` would otherwise derive it from the
  executable's filename).

## Known deferred items / extension notes

These are known limitations, intentionally deferred rather than fixed, from
the Phase 2 build ledger
(`.superpowers/sdd/2026-08-13-phase2-worktree-mantine-ui/progress.md`). Be
aware of them if your change touches the same area:

- **N+1 queries**: `worktreesWatching` + `resourceTitle` (timeline.go) call
  `watcherdb.SubscribersOf`/`GetResourceState` + `registry.List` per event
  row; `enrichResourceDTO` calls `GetResourceState` per resource row. Fine at
  current volume; batch these if event/resource counts grow significantly or
  if Phase 4 (Slack) adds a lot more resources.
- **SSE type-assertion fragility**: `handleStream` does `w.(http.Flusher)` to
  get a flusher. This breaks if any middleware wraps the `ResponseWriter`
  without also implementing `Flusher`. If Phase 5 (or anything) adds HTTP
  middleware in front of the mux, switch to `http.NewResponseController(w)`
  instead.
- **Resources not invalidated on SSE**: `useSSE` invalidates `["timeline"]`
  and `["worktrees"]` on `events_new`, but not `["resources", path]` — a
  detail page's resource cards won't auto-refresh on a new event without a
  poll-on-view trigger (page remount) or manual refresh.
- **Global timeline dedup by event id**: `collectTimelineRows` dedupes on
  `e.id` because today watcher writes exactly one resource per event. If
  Phase 4 (Slack) starts linking multiple resources to a single event, this
  dedup (and the underlying `SELECT DISTINCT` query) will need revisiting —
  likely a query-level `GROUP BY`/windowed subquery that picks one resource
  per event *before* the SQL `LIMIT` is applied (today, dedup happens
  *after* `LIMIT`, so a page could theoretically come back under-filled;
  not observable yet because it never fires).
