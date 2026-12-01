# Pebble watch app

## Intent

A worktree app for the Pebble Time 2 that shows, at a glance from the wrist, what the macOS menu
bar app's `/mini` page shows: activity and tasks, plus followed resources. It connects to
`worktree ui` over the home network through a small API made for it (`/api/smartwatch/*`).

It is a glance-and-triage tool, not a second web UI. Reading, filtering and marking things read
or unread are in scope. Anything that needs typing or a big screen leaves for the phone or the
computer.

## What the spike established

The connectivity spike (`pebble/` at the time of writing) ran on the real hardware: a Pebble
Time 2 paired to a Samsung Galaxy Z Fold8 (Android), talking to `worktree ui` on a Mac over
`https://<name>.local:8476`.

| Question | Answer | Evidence |
| --- | --- | --- |
| Can PebbleKit JS on Android resolve `.local`? | **Yes** | `https .local: HTTP 401 in 22ms` |
| Does it accept worktree's private CA? | **Yes**, once `ui-ca.pem` is installed on the phone | same request; the Pebble app's `network_security_config.xml` trusts user CAs |
| Which permission covers it? | `LocalNetwork` (no `Internet` domain) | `perm LocalNetwork: granted`; `PluginNetworkPolicy.kt` classes `.local`, `.home.arpa`, `.internal`, RFC 1918, link-local and `100.64.0.0/10` as local |
| Can it read custom response headers? | Yes | `login header readable: yes` |
| Does the browser cookie login work? | **No.** The POST passes the forgery guard (`HTTP 200`), but the cookie is never sent back (`cookie kept: no (401)`) | PKJS runs in a hidden WebView loaded from `file://`, so the server's cookie is a third-party, `SameSite=Lax` one |
| Does the bearer-token login work? | **Yes** | `watch login: OK as "Smartwatch — pebble_time_2_black_gray"` |
| Does the token survive relaunches? | Yes (PKJS `localStorage`) | second launch: `token: saved from an earlier run` |
| Latency? | ~50 ms per request, ~230 ms for the first after launch | `5 pings: min 48 · median 50 · max 51ms` |
| Off the home network? | Not reachable (by design, for now) | — |

The full set of platform findings is kept, and maintained, in
`docs/reverse-engineering/pebble-platform.md`. Other facts from the Pebble mobile app's source
([coredevices/mobileapp](https://github.com/coredevices/mobileapp)) that shape the design:

- PKJS starts when the watch app starts and stops when it exits; there is no background
  execution on the phone for a watchapp. Every launch starts a fresh JS context.
- Settings appear in the Pebble app only if the app declares the `configurable` capability or a
  `configPage`.
- `Pebble.sendAppMessage` fails after 5 s without the watch accepting, values can't be nested
  objects, and keys must be declared `messageKeys`.
- Android has `fetch`, iOS doesn't; the app uses `XMLHttpRequest` so it would also run on iOS.

## Goals (v1)

- **Three top-level views: Activity, Tasks, Resources**, each with an unread or attention count.
- **Activity:** the global feed, newest first, paged. Filters: unread only, humans only, and
  a type filter (the web UI's categories). Select an event to see its details; mark it read or
  unread from there.
- **Tasks:** open tasks in master order, with state, priority, star, due date and unread count.
  Select one to see its details.
- **Resources:** every followed resource (`AllResources`) with type, title, status and unread
  count. Select one to see **that resource's activity**, with the same filters and actions as
  Activity, plus "mark resource read".
- The app's launcher entry shows the unread count after each run (an app glance).
- Works with buttons alone; touch scrolls and selects as a bonus.
- Never marks anything read by viewing it. Only an explicit action does, as in the web UI.

## Non-goals (v1)

- Reaching the server off the home network. (Tailscale addresses are already `LocalNetwork` to
  the Pebble app, so this may come cheaply later; see "Later".)
- Push: no notifications from worktree to the watch while the app is closed. Phone notifications
  already reach the watch.
- Writing to GitHub, Jira or Slack. Creating or editing worktrees or resources.
- iOS testing (the code avoids Android-only APIs, but only Android is tested).
- Other watches (`gabbro`, `basalt`, ...). `PBL_*` guards keep the door open.

## Architecture

```
watch (C)  <-- AppMessage (BLE) -->  PKJS on the phone (JS)  <-- HTTPS, bearer -->  worktree ui
 renders lists, holds                 auth, requests, paging,                        /api/smartwatch/*
 at most one page                     maps row index -> id                           shapes data for the watch
```

- **The server does the shaping.** `/api/smartwatch/*` routes answer exactly what a watch row
  needs: short, plain-text, pre-truncated strings and small integers. Markdown, Slack mrkdwn and
  HTML are stripped on the server. The watch's 128 KB heap and AppMessage's small buffers can't
  absorb a `TimelineEvent`. Each route is a `Server` method (per the repo's rule that handler and
  CLI share read logic), so it is testable without HTTP.
- **PKJS is thin.** It stores settings and the token, makes requests, splits responses into
  AppMessages, and keeps the mapping from a row's index to its real id. The watch never sees an
  event id, so its memory holds only what it draws.
- **The watch is a renderer** with a small amount of state: the current screen stack, the loaded
  rows, and the filters (persisted with `persist_*`).

### Why not reuse the existing routes

`/api/timeline` and friends answer browser-sized DTOs (bodies, URLs, worktree lists, match
snippets) and use cookie auth. Opening them to the bearer token would widen what a watch token
can do and couple the watch to the web UI's DTOs. Dedicated routes keep the token's reach small
and the payloads tiny.

## Server

### Auth: scope watch sessions (do this first)

Today a watch token is an ordinary `ui_sessions` token: the routes only accept it as a bearer
header, but the same token would work as a `worktree_session` cookie on every other route.
Before any write route lands:

- Add `scope TEXT NOT NULL DEFAULT ''` to `ui_sessions` (`''` = browser, `'smartwatch'`), with a
  `schemaVersion` bump.
- `uisession.Store.Create` takes the scope; `Lookup` returns it.
- `requireSession` refuses a smartwatch-scoped session on non-smartwatch paths, and a browser
  session on smartwatch paths, whichever way it arrives.
- The Devices tab shows a watch icon for the scope. Revoking works as now.
- The label: map the Pebble model string (`pebble_time_2_black_gray`) to a readable name on the
  watch side ("Pebble Time 2"), not the server.

The forgery-guard exemption for `/api/smartwatch/` stays. The spike showed the Android WebView's
POSTs pass the guard anyway, but nothing here controls what headers the Pebble app sends, and the
exemption is sound for a header-only credential.

### Routes

All `GET` unless noted; all answer `api_version` alongside the payload. Strings are capped on
the server (titles 60 chars, subtitles 40, bodies 600). Times are Unix seconds, so the watch can
render "5m" itself against its own clock.

| Route | Answers |
| --- | --- |
| `POST /login` | (exists) `{token, handle, label}` |
| `GET /ping` | (exists) app unread summary; becomes the home screen's data |
| `GET /home` | `{activity: {unread}, tasks: {open, unread}, resources: {count, unread, attention}}` |
| `GET /activity?unread_only&humans_only&types&before&limit` | `{rows: [{id, title, sub, ts, unread, can_mark, kind}], next}` via `Server.Timeline` |
| `GET /event?id` | `{title, sub, body, ts, author, resource: {type, id, title}, unread, can_mark}` |
| `POST /event-read` `{id, ts}` / `POST /event-unread` `{id, ts}` | `{unread}`, through `MarkEventRead` / `MarkEventUnread` |
| `GET /tasks` | `{rows: [{id, ref, title, state, priority, starred, due, unread}]}` |
| `GET /task?id` | task details: description (plain), subtasks done/total, blockers, links |
| `GET /resources` | `{rows: [{type, id, title, sub, status, unread, attention}]}` via `AllResources` + attention |
| `GET /resource-activity?type&id&...` | as `/activity`, for one resource |
| `POST /resource-read` `{type, id, through_ts}` | as `/api/resource-read` |

`kind` is a one-letter class (PR, Jira, Slack, CI, task) the watch maps to an icon. `sub` is
"resource · author", already joined. The server owns all of these strings so wording changes
never need a watch rebuild.

Every route reads the DB only, so no watcher toggle checks are needed (v2's Slack thread view is
the exception; see "Later").

## AppMessage protocol

Message keys are declared in `package.json`. One request from the watch, then a stream of
messages back:

- Watch → phone: `REQ` (a request kind: home, list, detail, action), `REQ_ID` (incremented per
  request), and parameters (`LIST` kind, `FILTERS` bitmask, `TYPES` bitmask, `INDEX` of the row
  acted on, `PAGE`).
- Phone → watch: `REQ_ID` on every message (the watch drops answers to requests it has moved
  on from), then `ROW` messages (`INDEX`, `TITLE`, `SUB`, `TS`, `FLAGS`: unread, can-mark, kind
  bits), then an `END` message (`COUNT`, `HAS_MORE`), or `ERROR` (`CODE`, `TEXT`).
- One row per message (well under 512 bytes) keeps messages small and lets the list draw as
  rows arrive. PKJS queues sends; only one is ever in flight.
- Pages of 20 rows. Scrolling to the last row asks for the next page.
- The watch keeps at most the current list plus one detail view; going back to a list refetches
  it. Rows cost ~150 bytes, so even 100 loaded rows are 15 KB.

## Watch UI

### Screens

```
Home (MenuLayer)                 Activity / Resource activity (MenuLayer)      Event (ScrollLayer)
 Activity        12 unread  -->   ● Review requested            5m      -->    PR title
 Tasks       4 open · 2 new       ui-team/foo #42 · alice                      Review requested
 Resources   9 · 3 need you       ○ CI passed                  12m             by alice · 5m ago
                                   …                                           body text …
                                                                               [hold Select: actions]
```

- **Home:** three rows with their counts, from `/home`. Select opens the list.
- **Lists:** one `MenuLayer` row per item, two lines: title, then "sub · age". Unread rows get a
  dot and bold title. A header names the list and any active filters ("Activity · unread · humans").
- **Event, task:** a `ScrollLayer` with the full text. Up/Down scroll.
- **Resource:** Select opens its activity list; the header is the resource's title.
- **Empty, loading, offline:** a centered line ("Nothing unread", "Loading…",
  "Can't reach worktree. Same Wi-Fi?"), never a blank screen. The last-fetched home counts are
  cached on the watch so the home screen shows something at once, marked with its age.

### Buttons

| Button | Lists | Detail |
| --- | --- | --- |
| Up / Down | move | scroll |
| Select | open | (nothing; reserved) |
| Hold Select | **action menu** (below) | **action menu** |
| Back | previous screen (exits from Home) | back to the list |

Holding Select opens the SDK's `ActionMenu`, the standard Pebble long-press menu:

- **On a list:** Unread only ✓ · Humans only ✓ · Type ▸ (the web UI's categories: comments,
  reviews, commits, CI, status, …, per resource type) · Mark all shown read (resource activity
  only) · Refresh.
- **On an event:** Mark read / Mark unread (only when `can_mark`) · Mark resource read ·
  Open resource activity.
- **On Home:** Refresh · Log out (forget the token).

Filters apply to every list and persist across launches, like the web UI's Unreads only and
Humans only. Touch: swipe scrolls, tap selects (the SDK's touch bridge on `MenuLayer`).

### Unread semantics

Exactly the web UI's. The server decides `unread` and `can_mark`. Opening an event never marks
it read. After a mark, the row updates in place from the server's answer; on failure it shows a
short error and keeps its old state. No undo in v1: marking again reverses it.

### App glance

After each successful `/home`, the watch sets its app glance to "12 unread · 2 tasks". It shows in
the launcher and is the only thing on the watch that stays current while the app is closed (and
only as of the last run).

## Settings and pairing

The Pebble app's settings page (a `data:` URL, as in the spike) asks for the `.local` name, port
and password. The password goes straight to `/login` and is never stored; the token lives in
PKJS `localStorage`. A 401 on any request forgets the token and shows "Logged out: open Settings
in the Pebble app". There is no IP field in v1: `.local` worked, and the IP was only a spike
fallback.

## Build and distribution

- Source: `pebble/` in this repo (C in `src/c/`, PKJS in `src/pkjs/`), emery only, same UUID as
  the spike so installs upgrade in place.
- `make build-pebble` builds locally; `.github/workflows/pebble.yml` builds every push touching
  `pebble/` with pinned versions (pebble-tool 5.3.0, SDK 4.44) and uploads the `.pbw`.
- Install: download the CI artifact on the phone and open the `.pbw`. If that gets tedious, a
  rolling GitHub pre-release with a stable URL is a small follow-up.
- Not in the Pebble appstore: it needs a personal server and CA, so it's of no use to others
  as-is.

## Testing

- **Server:** Go tests per route (`internal/webui/smartwatch_*_test.go`), parallel where the
  helpers allow, covering scope enforcement, truncation, filters and paging.
- **PKJS:** the request/row-splitting code in a plain module with no `Pebble` globals, so it can
  be unit tested with Node (`node --test`) in CI.
- **Watch:** build in CI. Emulator screenshots (`pebble install --emulator emery` +
  `pebble screenshot`) are worth adding to CI if the emulator runs on GitHub's runners; it didn't
  in this sandbox.
- **On the wrist:** a short manual checklist in `pebble/README.md`.

## Milestones

1. **Session scope** and the `/home`, `/activity`, `/event`, mark read/unread routes.
2. **Watch app v1, part 1:** settings and pairing, Home, Activity with filters, event detail,
   marking, glance.
3. **Part 2:** Tasks (list and detail), Resources, resource activity, mark resource read.
4. Polish: offline states, touch, icons per kind, a vibe when a refresh finds new unread.

## Later

- **v2: Slack threads.** From a Slack resource, open the thread itself (not just its activity)
  and scroll back through it. Needs a paged, plain-text route (`/thread?id&before`) built on
  `SlackThreadMessages`; that route must respect the Slack watcher toggle and degrade to the DB.
  Viewing never marks the thread read.
- Task state changes from the watch (todo → in progress → done), and **dictation** to create a
  task (the Pebble Time 2 has a mic; `dictation_session_*`).
- Timeline pins for tasks with due dates (local pins from PKJS, `Timeline` permission).
- Off-network access through Tailscale (a `100.x` address is `LocalNetwork` to the Pebble app;
  the certificate and `ui.allowed_hosts` would need that address too).
- Click-through from an event to related tasks, and from a task to its resources.

## Open questions

- Should Resources sort by attention (as `worktree attention` does) or by most recent activity?
  Attention seems more useful on a small screen; it needs `AttentionInput` across all worktrees.
- Should Activity default to "unread only"? On a watch that is probably the common case.
- Is the type filter worth its menu depth in v1, or are unread-only and humans-only enough?
