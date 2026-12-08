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

- **Three top-level views: Activity, Tasks, Resources**, each with an unread count.
- **Activity:** the global feed, newest first, paged. Filters: unread only (**on by default**),
  humans only, and a type filter (the web UI's categories). Select an event to see its details;
  mark it read or unread from there.
- **Tasks:** open tasks in master order, with state, priority, star, due date and unread count.
  Select one to see its details.
- **Resources:** every followed resource (`AllResources`) with type, title, status and unread
  count, **sorted by most recent activity**. Select one to see **that resource's activity**, with
  the same filters and actions as Activity.
- **Mark all read** from any list, after a confirmation that lists exactly what will be marked,
  as the web UI's does.
- **Undo** for every mark, from a toast bar, as in the web UI.
- **Open on desktop** and **Switch cmux** for any event, task or resource: take it to the
  computer running `worktree ui`.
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
| `GET /home` | `{activity: {unread}, tasks: {open, unread}, resources: {count, unread}, cmux}` |
| `GET /activity?unread_only&humans_only&types&before&limit` | `{rows: [{id, title, sub, ts, unread, can_mark, kind}], next}` via `Server.Timeline` |
| `GET /event?id` | `{title, sub, body, ts, author, resource: {type, id, title}, unread, can_mark}` |
| `POST /event-read` `{id, ts}` / `POST /event-unread` `{id, ts}` | `{unread}`, through `MarkEventRead` / `MarkEventUnread` |
| `GET /tasks` | `{rows: [{id, ref, title, state, priority, starred, due, unread}]}` |
| `GET /task?id` | task details: description (plain), subtasks done/total, blockers, links |
| `GET /resources` | `{rows: [{type, id, title, sub, status, unread, last_activity, cmux_switchable}]}` via `AllResources`, newest activity first |
| `GET /resource-activity?type&id&...` | as `/activity`, for one resource |
| `POST /mark-all/preview` `{scope, filters}` | `{token, summary, rows: [...first 20], more, kept}`: what a mark all read would mark (see "Mark all read") |
| `POST /mark-all` `{token}` | `{marked, summary, undo}`: marks exactly the previewed set |
| `POST /undo` `{id}` | `{undone}`; 409 when something changed since, 410 after the window |
| `POST /open-desktop` `{kind, id}` | `{opened}`: opens the item's full-UI link in the server machine's browser |
| `POST /cmux-switch` `{kind, id}` | `{workspace}`: selects the item's cmux workspace; 404 when none matches, 409 when cmux is off |

Every write answers `undo: {id, summary, expires_in}`. The server keeps what an undo needs (the
cursors and marks it replaced, as `/api/resource-read/restore` takes them) in memory, per
session, for 30 s: the watch offers an undo for the web UI's 10 s (`UNDO_WINDOW_MS`), and the
rest is room for answering the confirmation that a double-click undo opens (see "Undo"). A server
restart drops pending undos, which is acceptable for an offer this short.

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
 Resources      9 · 3 unread      ○ CI passed                  12m             by alice · 5m ago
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

The rule: **Select opens, holding Select shows everything, double-clicking Down marks read,
double-clicking Up undoes, and every double click asks before it acts.** The shortcuts mean the
same thing on every screen, so they are learned once.

| Button | Home | Lists (Activity, Tasks, Resources, resource activity) | Event detail | Task / resource detail |
| --- | --- | --- | --- | --- |
| Up / Down | move | move; **hold = fast scroll** | scroll | scroll |
| Select | open | open | **toggle read / unread** | — |
| Hold Select | action menu | action menu | action menu | action menu |
| **Double-click Down** | mark **everything** read… | mark **this list** read… | mark **its resource** read… | mark **its activity** read… |
| **Double-click Up** | undo… | undo… | undo… | undo… |
| Back | exit | back | back | back |

"…" means a confirmation comes first, always: a double click never acts on its own. Double-click
Up with nothing to undo gives a short double vibe and does nothing else.

Why double clicks: measured with kitchen-sink's "List holds" demo on the watch (see
`docs/reverse-engineering/pebble-platform.md`). Long presses on Up/Down would cost
hold-to-fast-scroll (the SDK drops a button's repeat once it has a long-click handler), while
repeating clicks plus double-clicks keep fast scrolling and responsive single clicks, and touch
swipes still scroll. In code: Up/Down use `window_single_repeating_click_subscribe` plus
`window_multi_click_subscribe(…, 2, 2, …)`, and the app moves the `MenuLayer` selection itself.

Holding Select opens the SDK's `ActionMenu`, the standard Pebble long-press menu. It lists every
action of the screen, the shortcuts included, so nothing is only reachable by a gesture. Choosing
an action there is already deliberate, so menu actions don't ask again, except mark all read,
whose confirmation is also its preview:

- **On a list:** Undo "Marked 12 read" (only while an undo is pending, first) · Mark all read… ·
  Unread only ✓ · Humans only ✓ · Type ▸ · Jump to top · Refresh.
- **Type ▸** lists the web UI's categories (`ui/src/lib/eventTypeFilter.ts`) grouped by source:
  GitHub ▸ Comments, Reviews, Commits, CI, Merged / closed, Edits · Jira ▸ Comments, Status,
  Assignee, Edits · Tasks ▸ Progress, Blockers, Created / deleted · Clear filter. Each is a
  checkmark toggle, as in the web UI.
- **On an event:** Undo · Mark read / Mark unread (only when `can_mark`) · Mark resource read… ·
  Open resource activity · Open on desktop · Switch cmux.
- **On a task or resource:** Undo · Mark its activity read… · Open on desktop · Switch cmux.
- **On a list row** (the action menu while a row is highlighted adds, below the list's own
  items): Open on desktop · Switch cmux, for that row's event, task or resource. In a
  resource's own activity list the items are for the resource itself: Open resource on desktop ·
  Switch cmux to resource. As built, an event's menu has no Mark read / Mark unread (Select
  toggles it) and no Open resource activity.
- **On Home:** Undo · Refresh · Mark everything read… · Log out.
- **Slack resources** offer no mark action anywhere: on Resources a highlighted Slack resource
  has no "Mark its activity read…" and double-click Down there gives a double vibe; the same
  holds in a Slack resource's own activity list. Open on desktop still works for them.

"Switch cmux" appears only when the server says cmux is available (see "Open on desktop and
Switch cmux").

Filters apply to every list and persist across launches, like the web UI's Unreads only and
Humans only. A list's header shows what is filtering it ("Activity · unread · humans · CI"),
so a short list never looks like missing data. Touch: swipe scrolls, tap selects (the SDK's
touch bridge on `MenuLayer`).

### Mark all read

Double-clicking Down (or the action menu's "Mark all read…") asks the server what would be marked for
the current screen's scope and filters, then shows a confirmation:

```
┌──────────────────────────┐
│ Mark 14 read?            │  header
│ 9 GitHub · 4 Jira · 1 task│  summary, as the web UI's checkboxes name it
├──────────────────────────┤
│ ● Review requested    5m │  the entries that will be marked:
│   ui-team/foo #42 · alice│  same rows as the list, scrollable
│ ● PROJ-12 → In Review 1h │
│   …                      │
│ and 6 more               │  (first 20 shown)
│ Filters keep 5 unread.   │  only when filters hide unread entries
└──────────────────────────┘     [✓] on the action bar beside Select
```

- **Select confirms; Back cancels;** Up/Down scroll the entries. A short vibe on success, then
  the list reloads (and, with unread only on, empties) and the undo toast appears.
- **It marks exactly what it lists**, as of the preview. The preview answers a `token` that pins
  the set (event ids and timestamps, and the cursor each resource would move to); confirming
  marks that set only, so anything arriving in between stays unread, as the web UI's "through
  what was shown" rule does.
- **Filters are respected.** Unlike the web UI's button, which moves whole resource cursors, a
  watch list may be filtered (humans only, a type), and marking hidden bot or CI events read
  would be a surprise. So the server moves a resource's cursor only when the listed entries are
  all of its unread up to that point, and otherwise marks the listed events one by one
  (`event_read`), leaving the hidden ones unread. The confirmation's last line says how many the
  filters keep unread.
- **Slack messages are never marked from the watch in v1.** Their read state is Slack's, and
  marking it belongs with v2's thread viewer. Slack rows can show in lists but have no mark
  action, a mark all read leaves them out, and the confirmation says so ("Slack messages stay
  unread"). No v1 watch route contacts Slack.
- **Scope by screen:** Home = everything unread (no filters); Activity = the list as filtered;
  resource activity = that resource's list as filtered; an event = its resource's unread; Tasks
  = the unread events of the listed tasks (task cursors); a task = its unread activity.
- **Nothing to mark:** no confirmation, just a toast "Nothing unread here".

### Open on desktop and Switch cmux

Two ways to take an item from the wrist to the computer running `worktree ui`:

- **Open on desktop** opens the worktree web UI in that computer's default browser, on the
  matching page: the same deep links as the menu bar app's "Open in full UI"
  (`ui/src/lib/fullUiLink.ts`).

  | From | Opens |
  | --- | --- |
  | An event | its first worktree's page with its resource selected and the event's details open: `/worktree/<path>?resource=<type>:<id>&event=<id>` (the home page with `?event=` when no worktree follows it; a task event opens its task) |
  | A task | its first worktree's page with the task open: `/worktree/<path>?task=<id>` (home with none) |
  | A resource | its first worktree's page with it selected: `/worktree/<path>?resource=<type>:<id>` |

  The server builds the link (a Go twin of `fullUiLink.ts`, on the loopback address
  `http://127.0.0.1:<port>`) and opens it in the **system default browser** only: `open` on
  macOS, `xdg-open` on Linux. Unlike `worktree ui`'s own launch (`browserOpenCommand` in
  `cmd/ui.go`), it never uses `cmux open`, even when the server runs inside cmux: Switch cmux is
  the way into cmux, where the item is likely open already. The shared opener takes that as an
  option rather than reading `CMUX_WORKSPACE_ID`. Named "desktop", not "Mac", because nothing in
  it is macOS-only.
- **Switch cmux** selects the cmux workspace of the item's first worktree that has one, and
  brings cmux to the front: the web UI's Shift+click (`useModifierOpen`, `api.cmuxSelect`) for
  the same item. Event → its `worktree_paths`; task → `taskWorktreePaths`; resource → the
  worktrees following it; matched by the server's `cmux.Match`.
- **Shown only where it can work.** `/home` answers `cmux: true` only when `s.cmuxEnabled()`
  (cmux reachable from the server and the Settings toggle on), as the web UI hides its cmux
  controls. Each row and detail carries `cmux_switchable` when a workspace matches, so the
  action never appears for an item with none.
- The watch sends only the item's kind and id. The server resolves the worktree paths, the link
  and the workspace itself, so a watch can never name an arbitrary path or URL to open.
- Afterwards the watch shows a toast: "Opened on desktop" or "Switched to <workspace>", or the
  error. Neither action is undoable (there is nothing to restore), and neither needs a
  confirmation: both come from the action menu.

**Open on phone is deferred (v3+).** Tested with kitchen-sink's "Open on phone" demo: a running
watchapp can't make the phone open anything. Only a settings-page handoff works, and only once
the user opens the app's Settings in the Pebble app themselves. Doing it unprompted would need an
Android companion app (see "Later").

### Undo

Every mark, single or all, shows a **toast bar** across the bottom of the screen:

```
│ ✓ Marked 14 read          │
│ ▲▲ to undo      ▬▬▬▬▬▬▭▭  │  double-click Up; the bar empties over 10 s
```

- **Double-click Up** while the toast shows asks "Undo: Marked 14 read?" (Select confirms, Back
  cancels). The action menu's Undo item undoes at once. The toast then reads "Undone" or
  "Couldn't undo: it changed since" (the server's 409) for 2 s.
- **One level:** a new mark replaces the pending undo, as the web UI's newest toast does.
- **The window:** the toast, like the web UI's (`UNDO_WINDOW_MS`), offers the undo for 10 s. The
  server keeps what the undo needs for 30 s, so a confirmation opened inside the 10 s can still
  be answered after them. The offer also ends when the app exits.
- The toast overlays the bottom two lines of any screen and follows navigation (marking from an
  event's detail and pressing Back still lets you undo from the list).
- Toggling one event read or unread (Select in its detail) is undoable the same way, though
  toggling again does the same thing.

### Unread semantics

Exactly the web UI's. The server decides `unread` and `can_mark`. Opening an event never marks
it read. After a mark, the row updates in place from the server's answer; on failure it shows a
short error toast and keeps its old state.

### App glance (removed in 1.2.0)

1.1.0 set the launcher's app glance to "12 unread · 2 tasks" after each `/home`. It only updated
while the app ran, so it went stale; 1.2.0 has no glance, and clears the one 1.1.0 left behind
with a single `app_glance_reload` at launch.

### As built: 2026-12-04 tweaks (1.2.0)

Design: `docs/superpowers/specs/2026-12-04-pebble-watch-tweaks-design.md`. Where it differs from
the text above, this wins.

- Task rows carry state and priority; they draw a web-UI-style checkbox (empty, half, done)
  tinted by priority: high SunsetOrange `0xF5`, medium ChromeYellow `0xF8`, low CobaltBlue
  `0xC6`, none black; white on a highlighted row.
- No double clicks anywhere. Undo lives in the hold-Select menu as "Undo: <action>" and always
  opens a confirmation (`markall_window` in undo mode) listing what it will change, from
  `GET /api/smartwatch/undo/preview`. The 10 s offer pauses while it is open. A single-mark undo
  uses the same list screen with one entry; there is no separate `confirm_dialog`.
- A permanent `ActionBarLayer` icon strip on every screen (`strip.c`) shows what each button
  does; the toast spans the content width and its hint reads "Hold ● for Undo".
- The app glance is gone (see above).

### As built: 2026-12-08 (1.3.0)

Design: `docs/superpowers/specs/2026-12-08-pebble-tasks-view-design.md`. Where it differs from
the text above, this wins. Not yet seen on the watch: no emulator was available.

- The Tasks list is grouped like the web UI's, with its view options; headings ("In progress",
  "Starred", "Other tasks", "Completed") show only when a pinned group (In progress or Starred) is shown with tasks, as the web UI's
  `groupHeaders`, and are never selectable.
- Hold-Select on Tasks has View… (Pin in progress, Pin starred, Show completed, Include archived
  while completed is on) and Sort… (Priority, State, Due date, Updated, Custom); both persist.
- Menu labels carry no glyphs: toggles read "<name>: On" / "<name>: Off" and submenus end in "…",
  because the check and arrow glyphs render as rectangles.
- A task's detail lists its subtasks, one `[x] ` / `[ ] ` line each.
- Select on a task's detail opens its activity, which replaces the detail (Back returns to the
  Tasks list).
- The task activity list has the activity filters, Mark its activity read… and Open task on
  desktop / Switch cmux to task.
- A one-line settings bar at the bottom of Activity, resource activity, task activity and Tasks
  summarises the filters ("Unread · Humans · CI", "All activity") or the sort and view
  ("Priority · Pinned: in progress, starred · +completed"); headers name only the list. Resources
  has none; the toast covers the bar while it shows.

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

0. ~~Spikes on hardware~~ (done: kitchen-sink's "List holds" and "Open on phone"; results in
   `docs/reverse-engineering/pebble-platform.md`).
1. ~~**Session scope** and the `/home`, `/activity`, `/event`, mark read/unread routes, with the
   server-side undo store.~~ (done)
2. ~~**Watch app v1, part 1:** settings and pairing, Home, Activity with filters, event detail,
   marking, the undo toast, glance.~~ (built; on-wrist checklist in `pebble/README.md` not yet run)
3. ~~**Mark all read:** the preview/confirm routes and the confirmation screen.
   **Open on desktop** and **Switch cmux**.~~ (built, server and watch; same caveat)
4. ~~**Part 2:** Tasks (list and detail), Resources, resource activity.~~ (built; same caveat)
5. Polish: offline states (the cached home with "as of …" and the error lines are built),
   touch (the SDK's bridge is enabled on every list and detail), icons per kind, a vibe when a
   refresh finds new unread. The last two are not built. **Next: run the on-wrist checklist.**

## Later

- **v2: Slack threads.** From a Slack resource, open the thread itself (not just its activity)
  and scroll back through it. Needs a paged, plain-text route (`/thread?id&before`) built on
  `SlackThreadMessages`; that route must respect the Slack watcher toggle and degrade to the DB.
  Viewing never marks the thread read; marking it read (in Slack) is an explicit action there, and mark all read can then include Slack threads.
- Task state changes from the watch (todo → in progress → done), and **dictation** to create a
  task (the Pebble Time 2 has a mic; `dictation_session_*`).
- Timeline pins for tasks with due dates (local pins from PKJS, `Timeline` permission).
- Off-network access through Tailscale (a `100.x` address is `LocalNetwork` to the Pebble app;
  the certificate and `ui.allowed_hosts` would need that address too).
- Click-through from an event to related tasks, and from a task to its resources.
- **v3+: Open on phone.** Open the item's web UI page in the phone's browser. A watchapp can't
  do it today (only a settings-page handoff works, after the user opens Settings themselves), so
  it needs an Android companion app that PKJS can hand the URL to.

## Decisions

- Resources sort by **most recent activity** (not attention).
- Activity defaults to **unread only**.
- The **type filter** is in v1, alongside humans only.
- **Mark all read** with a confirmation listing what will be marked, and **undo** from a toast,
  on every activity list (see "Mark all read" and "Undo").
- **Shortcuts are double clicks** (Down marks, Up undoes), keeping hold-to-fast-scroll, and every
  double click opens a confirmation before it acts. Measured on the watch.
- **Mark all read respects the list's filters**: it marks exactly what it lists.
- **No Slack marking in v1**; it comes with v2's thread viewer.
- **Open on desktop** and **Switch cmux** (only when cmux is available) in v1. **Open on phone**
  is deferred to v3+: a watchapp can't open the phone's browser without an Android companion app.

## Open questions

None at the moment.
