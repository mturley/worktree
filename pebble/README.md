# worktree for Pebble

A watch app for the **Pebble Time 2** (SDK platform `emery`) that talks to `worktree ui` over
the home network through the bearer-token `/api/smartwatch/*` API. Design:
[`docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md`](../docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md).

Home shows Activity, Tasks and Resources with their counts (cached on the watch, so it shows
something at once, marked with its age). Each opens a list (paged, filtered for Activity); a row opens its
event, task or resource's activity; you can mark events read, undo, mark everything read after a
confirmation, open the item in the Mac's browser and switch cmux to its workspace. It keeps the connectivity spike's UUID and a higher version (1.3.0; the spike was 1.0.1), so an
installed spike is upgraded in place.

Before changing anything here, read
[`docs/reverse-engineering/pebble-platform.md`](../docs/reverse-engineering/pebble-platform.md):
what the Pebble app, PebbleKit JS and the SDK actually do. Add to it whatever you learn.

## Layout

```
package.json             app manifest: emery only, LocalNetwork permission, "configurable", messageKeys
wscript                  waf build rules (SDK default)
src/c/main.c             start-up; the AppMessage inbox drops stale REQ_IDs and routes the rest
src/c/comm.c             requests to the phone: REQ_IDs, the window that asked, a busy-outbox slot
src/c/home_window.c      Home: three MenuLayer rows, cached counts, the hold-Select action menu (Log out)
src/c/list_window.c      Activity, Tasks, Resources, resource and task activity: one window type, paged rows
src/c/list_menu.c        a list's hold-Select action menu: filters, Type…, View…, Sort…, Jump to top, Refresh, Mark all read…, Open on desktop, Switch cmux
src/c/markall_window.c   mark all read's confirmation (its preview): its own rows, ✓ on an action bar
src/c/row_draw.c         one list row's drawing, shared by the lists and the confirmation
src/c/task_box.c         a task's state box and priority tint (pure mapping of ROW_FLAGS bits 16-19, plus its drawing)
src/c/strip.c            the action-bar icon strip every window uses: click config, icons, shared bitmaps
src/c/toast.c            the 2 s toast and the 10 s undo offer (held while the undo confirmation is open); sends REQ_UNDO
src/c/detail_window.c    an event's or task's detail: body, Select mark read/unread (a task: its activity), hold-Select menu
resources/images/        the strip's icons (check, up, down, menu, open, mark_read, mark_unread, mark_none), bitmaps because the fonts may lack glyphs
src/c/filters_store.c    the list filters, persisted (first launch: unread only)
src/c/status_layer.c     the centered state line ("Loading…", errors), never a blank screen
src/c/watch_time.h       the watch clock and UTC offset for rendering ages
src/c/home_cache.c       pure: the home counts' persist blob and the texts made from them
src/c/{rowstore,reltime,filters,reqid,reqwait}.c  pure units (host-tested; reqwait: the 16 s request timeout's state)
src/pkjs/index.js        the phone's Pebble glue: events, settings page, login
src/pkjs/app.js          the request dispatcher: one watch request -> AppMessages
src/pkjs/{api,sender,protocol,settings_page,bytes,device}.js  its modules (Node-tested)
```

## Building

CI builds every push that touches `pebble/` (`.github/workflows/pebble.yml`) and uploads the
`.pbw` as an artifact named `worktree-pebble-<sha>`.

Locally (SDK 4.44, pebble-tool 5.3.0, the versions CI pins):

```sh
uv tool install pebble-tool==5.3.0 --python 3.13
pebble sdk install 4.44
make build-pebble                     # -> pebble/build/pebble.pbw
cd pebble && pebble install --cloudpebble   # or --phone <ip>, after `pebble login`
```

## Installing from CI on the phone

Open the workflow run on GitHub in the phone's browser, download the artifact, unzip it and open
`pebble.pbw`: the Pebble app installs it (marked _sideloaded_). Allow **Local network** when asked.

## Server setup it needs

- `worktree ui` with remote access on (`worktree setup`), so HTTPS listens on `ui.https_port`
  (8476) and the `.local` name is in `ui.allowed_hosts`.
- worktree's CA (`ui-ca.pem`, next to `config.yaml`) installed on the phone. The Pebble app
  trusts user-installed CAs. On Samsung: Settings → Security and privacy → More security
  settings → Install from device storage → CA certificate.

Then, in the Pebble app: open the app → **Settings**, enter the `.local` name, port and
`ui.password`, and save. The password is swapped for a session token at once and then forgotten;
the session shows up in the web UI's Settings → Devices as "Smartwatch — …", where it can be
revoked.

## Buttons

| Where | Up / Down | Select | Hold Select | Back |
| --- | --- | --- | --- | --- |
| Home | tap: move, hold: fast scroll | open the list | menu: Undo, Refresh, Mark everything read…, Log out | exit |
| A list | tap: move, hold: fast scroll; swipe scrolls | open the row | menu: Undo, filters (Activity), Jump to top, Refresh, Mark all read…, Open on desktop, Switch cmux | back |
| Resources | tap: move, hold: fast scroll | the resource's activity | as a list; the items act on the highlighted resource (a Slack resource: no mark all) | back |
| A task's activity | as a list | open the row | menu as a list, with Open task on desktop and Switch cmux to task acting on the task (row items act on the highlighted row) | back to Tasks |
| An event or task | scroll | event: toggle read / unread; task opened from Tasks: its activity; task opened from an activity row: nothing | menu: Undo, Mark resource / its activity read…, Open on desktop, Switch cmux | back |
| A confirmation | scroll | the check: do it | | cancel |

Every screen with buttons has a black icon strip down the right edge (`src/c/strip.c`, an
`ActionBarLayer`) showing what Up, Select and Down do: ▲ / open (with three dots: hold for the
menu) / ▼ on Home and lists; ▲ / mark read, mark unread or "cannot mark" / ▼ on an event; ▲ / open (menu dots when opened from an activity row) / ▼ on a
task; ▲ / ✓ / ▼ on a confirmation (✓ appears once the preview is in).

There are no double clicks (two quick taps read as one and undid a mark all). A toast shows for
2 s; one that offers an undo shows for 10 s with a bar that empties, and reads "Hold ● for Undo".
Opening or switching never offers an undo and never replaces one that is pending. Undo and Mark
all read always ask first, in a confirmation that lists what they will change (Undo's is the
server's preview of the undo: "Mark these 12 unread again?"); while it is open the offer's 10 s
is held, and Back starts a full 10 s again. Other menu choices act at once. Slack
rows are never marked from the watch. Switch cmux is offered only when the server said cmux is
available (Home's `cmux`) and the item has a workspace (`RF_CMUX`).

## On-wrist checklist

Nothing here runs without the watch, the phone and a running `worktree ui`, so it is done by
hand after each release. One line each, with what should happen.

1. First launch, nothing configured: "Open worktree's Settings…" fills the screen.
2. Settings with the `.local` name, port and password, then save: Home fills with counts.
3. First install over the connectivity spike (1.0.1 to 1.3.0): upgrades in place, and then either goes straight to Home (the spike's token is reused) or shows "Logged out: open Settings in the Pebble app" (the server refuses a spike token issued before session scopes); both are right.
4. Activity shows unread rows only (Unread only is on at first launch).
5. Hold Select, Humans only: CI and bot rows go away. Type… CI: only CI rows.
6. The action menu's labels read "Unread only: On/Off" and end submenus with "…", and none shows a rectangle (the toast's dot is drawn, not a glyph).
7. Event detail: Select marks read and a toast offers the undo with its bar and "Hold ● for Undo" (the dot is drawn, not a glyph).
8. A long event body (1.6 KB or more, such as a long PR description) opens and scrolls to its end.
9. Hold Select → "Undo: Mark unread again": the confirmation "Mark this unread again?" lists the event, the check undoes, and the list reloads. Two quick Up taps only move.
10. A plain toast (such as "Opened on desktop") shows for 2 s and the undo offer comes back.
11. The toast follows window pushes and pops (open a detail, go back, undo from the list).
12. Hold Select on Activity → Mark all read…: the confirmation shows the right count and rows, its check icon and action bar look right, and the check marks them.
13. Mark all read chosen from an action menu opens the confirmation after the menu closes.
14. Tasks and Resources open; a task opens its detail.
15. A resource opens its activity, and going back keeps the highlighted resource.
16. A Slack resource offers no "Mark its activity read…", and its menu has no mark all (also in its own activity list).
17. Open on desktop (event, task, resource row, and "Open resource on desktop" in a resource's activity): the Mac's browser opens the page, toast "Opened on desktop".
18. Switch cmux, if the server runs in cmux: cmux comes to the workspace and the toast says "Switched to …"; without cmux the item is absent.
19. Back from a loading list never shows its rows on another screen.
20. Airplane mode: Home shows the cached counts marked "as of …"; lists say "Can't reach worktree. Same Wi-Fi?".
21. Revoke the watch in the web UI's Settings → Devices: the next request shows "Logged out…".
22. Home → hold Select → Log out: "Open worktree's Settings…" and no counts; saving Settings with the password fills Home again.
23. Undo from the hold-Select menu (Home, a list, a detail) shows "Undone", and the screen reloads.
24. Mark an event read in its detail, go Back to Home: the Activity count dropped.
25. Turn Bluetooth off on the phone mid-load: an error appears within about 16 s, not an endless "Loading…".
26. Log out right after a mark: the undo offer is gone, and Home's header no longer says "as of …".
27. Mark an event read, hold Select → Undo, and wait 15 s on the confirmation: the offer's bar does not move, and the check still undoes. Back instead: the toast comes back with a full bar.
28. Mark one event, mark another, hold Select → Undo: the confirmation names the newest mark (never "That undo was replaced").
29. The icon strip (not yet seen on the watch, no emulator was available when it was built): on
    every screen the icons are legible and the right ones show; list and Home row titles still fit
    two lines in the narrower rows; the toast is not covered by the strip and does not draw across
    it; an event's Select icon flips between mark read and mark unread after a toggle and after an
    undo, and shows the greyed "cannot mark" one for a Slack message; Up/Down still repeat when
    held, and hold Select still opens the menu, with the strip's highlight flashing as buttons are
    pressed.
30. Tasks list: a task in each state (empty, half, done with a check) and each priority tint (high orange-red, medium yellow, low blue, none black) is legible, and so is the highlighted row (white box, check in the highlight blue). Non-task rows still show the unread dot.
31. No launcher glance: after installing 1.2.0 over 1.1.0 and launching once, the app's entry in the launcher shows no "N unread · M tasks" text (and none ever appears; to be confirmed on emery that a reload with no slices clears it), including after a log out.
32. Tasks list headings ("In progress", "Starred", "Other tasks", "Completed"): grey bands, shorter than a task row, and the highlight never rests on one (on load, Up/Down, held Up/Down, Jump to top, after a reload); after Jump to top the first heading is still visible; Select on the list never opens a heading.
33. Tasks → hold Select → View…: Pin in progress, Pin starred, Show completed each read "…: On/Off" and change the list (the list reloads from the top); "Include archived" appears only while Show completed is on. Sort… lists Priority, State, Due date, Updated, Custom (the current one reads "<Sort>: On") and reordering follows the web UI. The choices survive quitting and reopening the app.
34. Tasks → a task → Select opens that task's activity (the header is the task's title; its strip shows open). Hold Select → filters (Humans only, Type…) apply to it. Select on a row opens the event's detail.
35. In a task's activity, hold Select → Mark its activity read…: the confirmation counts that task's unread events and the check marks them. Open task on desktop opens the task in the browser; Switch cmux to task appears only with cmux.
36. A task's activity replaces the task's detail: Back from it returns straight to the Tasks list, which reloads (view and sort kept, selection kept). Select on an activity row opens that event's detail, and Back returns to the activity list.

37. The settings bar (not yet seen on the watch, no emulator was available when it was built): a one-line bar at the bottom of Activity, a resource's activity, a task's activity and Tasks, left of the strip, in a small font. It is legible, black on white with a thin rule above it, and a long summary is cut with an ellipsis, not clipped. Activity reads "Unread" at first launch; toggling Humans only and a type changes it at once ("Unread · Humans · CI", "3 types" past two, "All activity" when nothing is on); a resource's and a task's activity show the same filters. Tasks reads "Priority · Pinned: in progress, starred" and follows View… and Sort… ("Due date · +completed, archived"). Resources has no bar.
38. The headers name only the list: "Activity", "Tasks", "Resources", or the resource's or task's title, never the filters. "Loading…", "Nothing unread" and errors sit between the header and the bar and never cover it; the menu's last row is not hidden behind the bar. A toast (mark, undo offer) draws over the bar and leaves it again afterwards.

## Debugging

- `pebble logs --cloudpebble` streams the watch's `APP_LOG` and PebbleKit JS `console.log`.
- For a real debugger: turn on **PKJS Debugger** in the Pebble app's settings (Debug section,
  shown once debug options are on), restart the watch app, then `chrome://inspect` on a computer
  with the phone on USB.

## Protocol

AppMessage keys are the `messageKeys` in `package.json`; the numeric values below live in
`src/c/proto.h` and are mirrored by `src/pkjs/protocol.js` (a test compares them). Every
phone-to-watch message carries `REQ_ID`; the watch drops any that is not the one it waits for
(`reqid.c`). A request whose answer stops coming gives up after 16 s (`comm.c`, `reqwait.c`).
One list row per message.

- Watch to phone: `REQ` (kind) with `REQ_ID`, plus `LIST`, `FILTERS`, `TYPES`, `INDEX`, `PAGE`,
  `ACTION` as the request needs.
  - `REQ` kinds: `REQ_HOME` 1, `REQ_LIST` 2, `REQ_DETAIL` 3, `REQ_ACTION` 4, `REQ_PREVIEW` 5,
    `REQ_CONFIRM` 6, `REQ_UNDO` 7, `REQ_LOGOUT` 8, `REQ_UNDO_PREVIEW` 9.
  - `LIST` kinds: `LIST_ACTIVITY` 1, `LIST_TASKS` 2, `LIST_RESOURCES` 3,
    `LIST_RESOURCE_ACTIVITY` 4, `LIST_CONFIRM` 5, `LIST_TASK_ACTIVITY` 6.
  - `TASK_VIEW` (Tasks list requests): bits `TV_PIN_IN_PROGRESS` 1, `TV_PIN_STARRED` 2,
    `TV_SHOW_COMPLETED` 4, `TV_INCLUDE_ARCHIVED` 8; bits 8-10 (`TV_SORT_SHIFT` 8) the sort index
    (priority 0, state 1, due 2, updated 3, custom 4; past the list is priority). PKJS sends them
    to `/tasks` as `pin_in_progress`, `pin_starred`, `show_completed`, `include_archived`, `sort`.
  - `ACTION`: `ACT_READ` 1, `ACT_UNREAD` 2, `ACT_OPEN_DESKTOP` 3, `ACT_CMUX` 4.
  - `FILTERS` bits: `FB_UNREAD_ONLY` 1, `FB_HUMANS_ONLY` 2; `TYPES` has bit _i_ set for type
    filter item _i_ (`TF_INDEX`).
- Phone to watch: a row is `ROW_INDEX`, `ROW_TITLE`, `ROW_SUB`, `ROW_TS` (Unix seconds),
  `ROW_FLAGS` (`RF_UNREAD` 1, `RF_CAN_MARK` 2, `RF_CMUX` 4, `RF_TASK` 8; bits 8-15 are the ASCII
  kind letter P, J, S, C, T, L or ?; bits 16-17 a task's state: 0 none, 1 not_started, 2
  in_progress, 3 done; bits 18-19 its priority: 0 none, 1 low, 2 medium, 3 high; a heading row of
  the Tasks list ("In progress", "Starred", "Other tasks", "Completed") has kind letter `H` and no
  other flags: PKJS remembers it at its index but detail, action and mark all on it answer "That
  item is gone" and send no request), then `END_COUNT` + `END_MORE` after the last row. Home is
  `HOME_*` counts and one `TF_INDEX`/`TF_GROUP`/`TF_LABEL` message per type filter item; detail is
  `DETAIL_*`; `TOAST_TEXT`/`TOAST_UNDO` (+ `UNDO_ACTION`, the undo's menu label); confirmation is `CONFIRM_*`
  (`CONFIRM_TITLE` carries an undo confirmation's question); failures are `ERR_CODE`
  (`ERR_UNREACHABLE` 1, `ERR_LOGGED_OUT` 2, `ERR_HTTP` 3, `ERR_NOT_CONFIGURED` 4) with `ERR_TEXT`.
  `NOW` is reserved for the phone's clock.
- The watch holds no ids: PKJS keeps the rows it sent and the watch names a row by `INDEX`.
- `REQ_LIST` asks for one page (`PAGE` 0 first; 20 rows): Activity and resource activity read
  `/activity` with the filters (page _n_ passes `before` = page _n-1_'s `next`; resource
  activity adds `type` and `id` from the remembered Resources row at `INDEX`), Tasks `/tasks` and
  Resources `/resources` (unfiltered and unpaged). Row indexes continue across pages, `END_COUNT`
  is the rows the list has so far and `END_MORE` whether there are more; page 0 replaces the
  rows PKJS remembers. PKJS sends at most the 100 rows the watch keeps, drops the answer of any
  list request that a newer one for the same list overtook, refuses a later page of a list it
  doesn't remember (the watch then reloads page 0), and fetches the home first when a `TYPES`
  mask arrives before it knows the type keys.
- `LIST_TASK_ACTIVITY` (`INDEX` = the Tasks row, never a heading) reads `/activity` with the
  filters and `task_id` of that row; its mark all scope (`INDEX` < 0) is `task_activity` with
  `task_id` and the filters. The Tasks list's mark all scope is `tasks` with `view` = the
  `TASK_VIEW` the list was last loaded with. A task's detail lists its subtasks (`[x] ` / `[ ] `
  per line, then "… and N more").
- `REQ_PREVIEW` (`LIST`, `INDEX`, `FILTERS`, `TYPES`) posts `/mark-all/preview` for the screen's
  scope: `LIST` 0 is Home (`all`, filters ignored); `INDEX` < 0 is the list itself (Activity:
  `activity` with its filters; resource activity: its `resource` with the filters; Tasks:
  `tasks`); `INDEX` >= 0 is a row: a task (`task`), an event (its `resource`, unfiltered, from its
  detail or read with `/event`), or on Resources the selected resource. Nothing to mark is the
  toast "Nothing unread here"; otherwise `CONFIRM_*`, the rows (remembered as `LIST_CONFIRM`) and
  an end. PKJS keeps the newest preview's token; `REQ_CONFIRM` posts it to `/mark-all` once and
  answers a toast carrying `CONFIRM_TOTAL` = marked (410: "That preview expired").
- Undo is preview then undo. `REQ_UNDO_PREVIEW` gets `/undo/preview` for the remembered undo and
  answers like a preview (`CONFIRM_*` with `CONFIRM_TITLE`, rows as `LIST_CONFIRM`, an end); 410
  is the toast "Too late to undo" and forgets the undo. `REQ_UNDO` then posts `/undo` once. The
  phone refuses it, with a toast and no POST, when no preview is on record ("Open Undo from the
  menu to confirm it") or when a newer mark replaced the previewed undo ("That undo was
  replaced").

## Tests

`make test-pebble` runs `npm run test:js` (Node) and `make -C pebble/test/c` (the pure C units
compiled on the host with the address and undefined-behaviour sanitizers).
