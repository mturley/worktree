# Pebble Watch App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the connectivity spike in `pebble/` with the v1 worktree watch app: Home,
Activity, Tasks and Resources lists with filters, event/task/resource details, read/unread marks,
mark all read with a confirmation, undo, open on desktop and switch cmux — all over the
`/api/smartwatch/*` API that is already on main.

**Architecture:** Two halves joined by AppMessage. **PKJS** (`pebble/src/pkjs/`, runs on the
phone) owns settings, the token, every HTTP call and the mapping from a row's index to its real
id; its logic lives in plain CommonJS modules with no Pebble globals, tested with Node. **The
watch** (`pebble/src/c/`) renders and keeps small state: the screen stack, the loaded rows, the
filters. Its non-UI logic (row store, request ids, relative time, filter bits) is in pure C files
that also compile on the host and are tested with a tiny C test runner. Window code is verified by
building and by the on-wrist checklist.

**Tech Stack:** Pebble C SDK 4.44 (`emery`), PebbleKit JS (XMLHttpRequest, localStorage, webpack
multi-JS bundling), Node 22 `node:test`, host `cc` for C unit tests, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md`. Read with it:
`docs/reverse-engineering/pebble-platform.md` (how the platform really behaves; add anything new
you learn), the "HTTP API surface" table and "Smartwatch API" section of
`docs/web-ui-architecture.md` (the exact route shapes), and `pebble/README.md`.

The server side is done and on main; **this plan changes no Go code**. Nothing here can be run
against the user's real server or watch from a cloud session: the last task ends with a hand-off
checklist for the user.

## Global Constraints

- Platform `emery` only; `sdkVersion` `"3"`; pebble-tool 5.3.0 and SDK 4.44 (CI pins them).
- Keep the UUID `20640583-f4d8-4f97-b54a-9f94ec100f73` so the installed spike upgrades in place;
  `displayName` becomes `"worktree"`; `version` `"1.0.0"`.
- Manifest: `capabilities: ["configurable"]`; `usesPermissions`: only `LocalNetwork`
  (`required: true`, reason `"To reach worktree on your computer over your home network"`).
- PKJS uses `XMLHttpRequest` only (never `fetch`), and its own timeout (XHR `timeout` does not
  exist on iOS): **10 s**.
- Settings: `.local` name, port (default `8476`) and password, on a `data:` URL page. The
  password goes straight to `POST /api/smartwatch/login` with `device` = the watch model and is
  never stored; the token lives in `localStorage` key `"token"`.
- **Any 401** forgets the token and shows `"Logged out: open Settings in the Pebble app"`.
- Unreachable server (status 0 / timeout): `"Can't reach worktree. Same Wi-Fi?"`.
- AppMessage: one send in flight at a time (PKJS queues); **one list row per message**; watch
  `app_message_open(inbox 2048, outbox 512)`.
- Every phone→watch message carries `REQ_ID`; the watch drops messages whose `REQ_ID` is not the
  one it is waiting for.
- Lists page **20** rows (`limit=20`); the watch keeps at most **100** rows; a list past that
  shows a last row `"Showing the newest 100"` and stops paging.
- **The watch never holds an event, task or resource id.** PKJS keeps the rows it sent and the
  watch refers to a row by its index.
- Strings arrive already cut by the server (60/40/600 runes); PKJS also caps each AppMessage
  string at a byte limit, cutting only on a UTF-8 boundary: title **255** bytes, sub **160**,
  body **2400**, other texts **255**.
- Times are Unix seconds; the watch renders ages itself: `now`, `5m`, `3h`, `2d`, then `Mar 4`.
- Viewing never marks anything read. Slack rows (`kind` `S`) offer no mark action.
- **Every double click opens a confirmation first**; action-menu choices act at once, except mark
  all read, whose confirmation is its preview.
- Undo is offered for **10 s** (`undo.expires_in`), one level deep; a new mark replaces it.
- Filters persist (watch `persist_*`); on first launch **Unread only is on**, Humans only off, no
  type filter.
- Exact copy from the spec: `"Loading…"`, `"Nothing unread"`, `"Nothing here"`,
  `"Nothing unread here"`, `"Mark N read?"`, `"and N more"`, `"Filters keep N unread."`,
  `"Slack messages stay unread."`, `"Undone"`, `"Couldn't undo: it changed since"`,
  `"Opened on desktop"`, `"Switched to <workspace>"`.
- C compiles with no warnings; host-tested C files include no `pebble.h`.

Out of scope here (spec milestone 5 polish, later): a vibe when a refresh finds new unread, icons
per kind, emulator screenshots in CI.

## Review Focus

- **A reply for a screen the user already left** (Back pressed while a list loads, or a quick
  double open) must never draw into the new screen. Pinned in Task 2 (`req_id` tests) and
  Task 4 (list window ignores stale `REQ_ID`s — host test on the dispatch function).
- **Revoked token or expired session mid-use** must land on "Logged out…", not a spinner or a
  crash, from any request. Pinned in Task 1 (`api.js` 401 test) and Task 3 (dispatcher test
  that `ERROR` code `401` routes to the logged-out state).
- **Titles with emoji or CJK near the byte cap** must not be cut mid-character (a broken UTF-8
  string renders as garbage or nothing). Pinned in Task 1 (`capBytes` tests).
- **A list longer than 100 rows** must stop cleanly with a final notice, never overflow the heap.
  Pinned in Task 2 (`rowstore` cap test).
- **Phone or server unreachable on launch** must show the cached home counts with their age, not
  a blank screen. Pinned in Task 3 (`home_cache` host test for encode/decode and age text).

---

### Task 1: PKJS core modules and their tests

**Files:**
- Create: `pebble/src/pkjs/api.js`, `pebble/src/pkjs/bytes.js`, `pebble/src/pkjs/sender.js`,
  `pebble/src/pkjs/settings_page.js`
- Create: `pebble/test/js/api.test.js`, `pebble/test/js/bytes.test.js`,
  `pebble/test/js/sender.test.js`, `pebble/test/js/settings_page.test.js`
- Create: `pebble/package.json` gets `"scripts": {"test:js": "node --test test/js/"}` (keep the
  `pebble` block)
- Modify: `.github/workflows/pebble.yml` — a `node --test pebble/test/js/` step before the build

**Interfaces:**
- Produces:
  - `bytes.js`: `capBytes(str, maxBytes) → string` (UTF-8 aware; returns the longest prefix whose
    UTF-8 encoding is ≤ maxBytes, ending in `…` when cut; `…` counts toward the limit).
  - `api.js`: `createApi({ xhr, storage, now })` → object with
    `login(host, port, password, device) → Promise<{label}>`,
    `get(path, query) → Promise<json>`, `post(path, body) → Promise<json>`,
    `hasToken() → bool`, `forget()`. `xhr` is a factory returning an XMLHttpRequest-like object
    (injected so Node tests use a fake). Base URL `https://<host>:<port>`; config read from
    `storage` key `"config"` (`{host, port}`), token from `"token"`.
    Rejections are `ApiError { status, code, message }` with `code` one of `"unreachable"`
    (status 0 or the 10 s timeout), `"logged_out"` (401 — and the token is removed first),
    `"http"` (anything else non-2xx; `message` from the JSON `error` field if present).
  - `sender.js`: `createSender(sendFn)` → `{ send(dict) → Promise }`; `sendFn(dict, ok, fail)` is
    `Pebble.sendAppMessage`'s shape; one in flight, FIFO, a failure rejects that send and moves on.
  - `settings_page.js`: `settingsHtml(config, hasToken) → string` (the `data:` page: host, port,
    password fields; Save navigates to `pebblejs://close#<json>`), and
    `parseSettings(response) → {host, port, password}` (trims, port defaults to `"8476"`, throws
    on bad JSON).

- [ ] **Step 1: Write the failing tests** (`node:test` + `node:assert/strict`)

`bytes.test.js`: `capBytes("hello", 255) === "hello"`; `capBytes("é".repeat(200), 255)` is valid
UTF-8, ≤ 255 bytes, ends with `"…"`; `capBytes("👍🏽".repeat(100), 20)` never splits a surrogate
pair (`Buffer.from(r).toString() === r`) and is ≤ 20 bytes; `capBytes("", 10) === ""`.
`api.test.js` (a fake xhr records method, url, headers, body; the test resolves it):
- `login` posts `{password, device}` to `https://mac.local:8476/api/smartwatch/login`, stores
  `token`, never stores the password (`storage` has no key containing it).
- `get("/api/smartwatch/home")` sends `Authorization: Bearer <token>`.
- a 401 rejects with `code "logged_out"` and `storage.getItem("token") === null` afterwards.
- `onerror` (status 0) rejects `code "unreachable"`; a request that never answers rejects
  `"unreachable"` after the 10 s timeout (inject a fake timer via `now`/`setTimeout` option).
- a 409 with body `{"error":"changed"}` rejects `code "http"`, `status 409`, `message "changed"`.
`sender.test.js`: three sends; the second `sendFn` call happens only after the first's `ok`; a
`fail` rejects that promise and the next is still sent.
`settings_page.test.js`: `parseSettings('{"host":" mac.local ","port":"","password":"p"}')`
→ `{host:"mac.local", port:"8476", password:"p"}`; `settingsHtml({host:"a<b"}, true)` escapes
`<` and its password placeholder says the token is kept when left empty.

- [ ] **Step 2: Run to verify they fail** — `cd pebble && node --test test/js/`: FAIL (modules missing).
- [ ] **Step 3: Implement the four modules** (CommonJS `module.exports`; no `Pebble`, `window` or
  `localStorage` globals inside them).
- [ ] **Step 4: Run to verify they pass** — same command: all PASS.
- [ ] **Step 5: CI and commit** — add the Node test step to `.github/workflows/pebble.yml`
  (`actions/setup-node@v4` with `node-version: 22`, then `node --test pebble/test/js/`).
  Commit `"Pebble: PKJS api, sender, settings and byte-cap modules"`.

---

### Task 2: Message protocol, row store and request ids (C + JS)

**Files:**
- Modify: `pebble/package.json` (`messageKeys`, replacing the spike's)
- Create: `pebble/src/c/proto.h` (shared constants), `pebble/src/c/rowstore.c/.h`,
  `pebble/src/c/reltime.c/.h`, `pebble/src/c/filters.c/.h`, `pebble/src/c/reqid.c/.h`
- Create: `pebble/src/pkjs/protocol.js`, `pebble/test/js/protocol.test.js`
- Create: `pebble/test/c/test_main.c` (a ~30-line assert runner), `pebble/test/c/Makefile`
  (`cc -std=c99 -Wall -Werror -I../../src/c` the pure files + tests, then run)
- Modify: `.github/workflows/pebble.yml` (`make -C pebble/test/c` step); `Makefile`
  (`test-pebble:` runs both test suites)

**Interfaces:**
- Produces:
  - `messageKeys` (exact names): `REQ`, `REQ_ID`, `LIST`, `FILTERS`, `TYPES`, `INDEX`, `PAGE`,
    `ACTION`, `ROW_INDEX`, `ROW_TITLE`, `ROW_SUB`, `ROW_TS`, `ROW_FLAGS`, `END_COUNT`,
    `END_MORE`, `ERR_CODE`, `ERR_TEXT`, `HOME_ACT_UNREAD`, `HOME_TASKS_OPEN`,
    `HOME_TASKS_UNREAD`, `HOME_RES_COUNT`, `HOME_RES_UNREAD`, `HOME_CMUX`, `TF_INDEX`,
    `TF_GROUP`, `TF_LABEL`, `DETAIL_TITLE`, `DETAIL_SUB`, `DETAIL_BODY`, `DETAIL_FLAGS`,
    `TOAST_TEXT`, `TOAST_UNDO`, `CONFIRM_TOTAL`, `CONFIRM_SUMMARY`, `CONFIRM_MORE`,
    `CONFIRM_KEPT`, `CONFIRM_SLACK`, `NOW`.
  - `proto.h`: request kinds `REQ_HOME=1, REQ_LIST=2, REQ_DETAIL=3, REQ_ACTION=4,
    REQ_PREVIEW=5, REQ_CONFIRM=6, REQ_UNDO=7, REQ_LOGOUT=8`; list kinds `LIST_ACTIVITY=1,
    LIST_TASKS=2, LIST_RESOURCES=3, LIST_RESOURCE_ACTIVITY=4, LIST_CONFIRM=5`; actions
    `ACT_READ=1, ACT_UNREAD=2, ACT_OPEN_DESKTOP=3, ACT_CMUX=4`; row flags `RF_UNREAD=1,
    RF_CAN_MARK=2, RF_CMUX=4, RF_TASK=8` with the kind letter in bits 8-15; filter bits
    `FB_UNREAD_ONLY=1, FB_HUMANS_ONLY=2`; error codes `ERR_UNREACHABLE=1, ERR_LOGGED_OUT=2,
    ERR_HTTP=3, ERR_NOT_CONFIGURED=4`.
  - `rowstore.h`: `#define ROWSTORE_MAX 100`; `typedef struct { char *title; char *sub; int32_t
    ts; uint32_t flags; } Row;` `void rowstore_reset(void); bool rowstore_set(uint16_t index,
    const char *title, const char *sub, int32_t ts, uint32_t flags);` (returns false at
    `index >= ROWSTORE_MAX`; grows `count` to `index+1`; replaces and frees an existing row)
    `uint16_t rowstore_count(void); const Row *rowstore_get(uint16_t index);`
    `bool rowstore_full(void);` Allocation via `malloc`/`free` (host and watch).
  - `reltime.h`: `void reltime_format(int32_t ts, int32_t now, char *out, size_t n);` →
    `"now"` (<60 s, and for future ts), `"5m"`, `"3h"`, `"2d"` (<7 d), else `"Mar 4"`; `ts == 0`
    → `""`.
  - `filters.h`: `typedef struct { uint32_t bits; uint32_t types; } Filters;`
    `void filters_header(const char *list_name, Filters f, const char *const *type_labels,
    uint8_t n_types, char *out, size_t n);` → e.g. `"Activity · unread · humans · CI"` (type
    labels in index order; more than two types → `"· 3 types"`).
  - `reqid.h`: `uint32_t reqid_next(void); bool reqid_is_current(uint32_t id);` — a new request
    makes every older id stale.
  - `protocol.js`: `rowDict(reqId, index, row) → dict` (kind letter, flags bits, capped strings),
    `endDict(reqId, count, more)`, `errorDict(reqId, apiError)` (maps `ApiError.code` to
    `ERR_*`), `homeDicts(reqId, home) → dict[]` (one counts dict, then one `TF_*` dict per type
    filter item, flattened in order, with `TF_GROUP` the group label), `detailDict(reqId,
    detail)`, `toastDict(reqId, text, undoable)`, `confirmDict(reqId, preview)`; and
    `filterQuery(filters, typeKeys) → {unread_only?, humans_only?, types?}` turning the watch's
    bits back into the API's query (types: comma-joined item keys selected by bit index).

- [ ] **Step 1: Write the failing tests**

C (`test_main.c`, one function per case, `CHECK(expr)` macro):
- `rowstore`: set 0..2 → count 3, get(1)->title equal; set index 100 → false and count stays;
  `rowstore_full()` true after index 99; replacing row 1 frees the old strings (run under
  `-fsanitize=address` in the Makefile, so a leak or double free fails).
- `reltime`: now=1000: ts=990 → `"now"`; 700 → `"5m"`; 1000-3*3600 → `"3h"`;
  1000-2*86400 → `"2d"`; 0 → `""`; a ts 10 days old renders as `Mon D` (use a fixed epoch:
  `reltime_format(1709510400 /* 2024-03-04 */, 1709510400 + 10*86400, …)` → `"Mar 4"`).
- `filters_header`: bits unread|humans, types bit 3 with labels `{…,"CI"}` →
  `"Activity · unread · humans · CI"`; no bits → `"Activity"`; three types → `"Activity · 3 types"`.
- `reqid`: `a = reqid_next(); b = reqid_next();` → `reqid_is_current(b)` and `!reqid_is_current(a)`.
JS (`protocol.test.js`): `rowDict(7, 3, {kind:"P", title:"x", sub:"y", ts:5, unread:true,
can_mark:true, cmux_switchable:false})` → `{REQ_ID:7, ROW_INDEX:3, ROW_TITLE:"x", ROW_SUB:"y",
ROW_TS:5, ROW_FLAGS: 1|2|(80<<8)}`; a `task_id` sets `RF_TASK`; `errorDict(1, {code:
"logged_out"})` → `ERR_CODE 2`; `filterQuery({bits:1, types:0b1001}, ["pr.comments","pr.reviews",
"pr.commits","pr.ci"])` → `{unread_only:"1", types:"pr.comments,pr.ci"}`; `homeDicts` emits
1 + N dicts with `TF_INDEX` 0..N-1.

- [ ] **Step 2: Run to verify they fail** — `make -C pebble/test/c` and `cd pebble && node --test test/js/`: FAIL.
- [ ] **Step 3: Implement** the C files (no `pebble.h`; `<stdint.h>`, `<stdbool.h>`,
  `<string.h>`, `<stdio.h>`, `<stdlib.h>`, `<time.h>` only — check each is available in the
  Pebble newlib build; `reltime` uses its own month table, not `strftime`) and `protocol.js`.
- [ ] **Step 4: Run to verify they pass**; also `make build-pebble` compiles (the spike's
  `main.c` may still reference old keys: replace it with a minimal `main.c` that opens AppMessage
  and pushes an empty window, to be filled by Task 3).
- [ ] **Step 5: CI, docs and commit** — workflow step `make -C pebble/test/c`; Makefile
  `test-pebble`; a "Protocol" section in `pebble/README.md` listing the keys and kinds. Commit
  `"Pebble: message protocol, row store, request ids, relative time, filters"`.

---

### Task 3: App shell — settings, login, Home, glance, error states

**Files:**
- Create: `pebble/src/pkjs/device.js`
- Create: `pebble/src/pkjs/app.js` (request dispatcher: `handle(payload) → Promise`, built from
  `createApi`, `createSender`, `protocol`; no Pebble globals — `index.js` passes them in),
  `pebble/test/js/app.test.js`
- Rewrite: `pebble/src/pkjs/index.js` (only Pebble glue: `ready`, `appmessage` → `app.handle`,
  `showConfiguration`/`webviewclosed` → settings + login)
- Create: `pebble/src/c/main.c` (init, AppMessage open + inbox dispatch by window),
  `pebble/src/c/comm.c/.h` (`comm_request_home()`, etc.: each takes a fresh `reqid_next()`),
  `pebble/src/c/home_window.c/.h`, `pebble/src/c/home_cache.c/.h` (pure: encode/decode the counts
  to a persist blob + age), `pebble/src/c/status_layer.c/.h` (the centered one-line state text),
  `pebble/src/c/glance.c/.h`
- Modify: `pebble/package.json` (`displayName "worktree"`, `version "1.0.0"`), `pebble/README.md`
  (drop "connectivity spike"; describe the app); `.claude/CLAUDE.md` (`pebble/` line: no longer
  "Currently the connectivity spike")
- Test: `pebble/test/c/test_main.c` (home_cache cases), `pebble/test/js/app.test.js`

**Interfaces:**
- Consumes: Task 1 modules; Task 2 `protocol.js`, `proto.h`, `reqid`, `reltime`.
- Produces:
  - `app.js`: `createApp({ api, send, now })` → `{ handle(payload) }`. `REQ_HOME` → `GET
    /api/smartwatch/home` → `homeDicts` (and remembers the type-filter keys, in order, for later
    `filterQuery` calls). Not configured (no `config` or no token) → `errorDict` with
    `ERR_NOT_CONFIGURED`. Any `ApiError` → `errorDict`.
  - `device.js`: `deviceName(watchInfo) → string` — the login's `device` label: a model starting
    `pebble_time_2` → `"Pebble Time 2"`; otherwise the model with `_` → space; no info →
    `"Pebble"` (tested in `app.test.js`).
  - `home_cache.h`: `typedef struct { int32_t act_unread, tasks_open, tasks_unread, res_count,
    res_unread; int32_t fetched_at; } HomeCounts;` `void home_cache_encode(const HomeCounts *c,
    uint8_t *buf, size_t n); bool home_cache_decode(const uint8_t *buf, size_t n, HomeCounts
    *out);` (versioned: first byte `1`; a wrong version or length → false).
  - Home window: three `MenuLayer` rows — `"Activity"` / `"<n> unread"`, `"Tasks"` /
    `"<open> open · <unread> new"`, `"Resources"` / `"<count> · <unread> unread"`; shows cached
    counts immediately with `"as of <reltime>"` in the header until fresh ones arrive.
    Select opens the list window (Task 4) for that row.
  - Error/status texts are the Global Constraints' exact copy; `ERR_NOT_CONFIGURED` →
    `"Open worktree's Settings in the Pebble app"`.
  - Glance: after each fresh home, `"<n> unread · <m> tasks"` via `app_glance_reload`.
  - `main.c` calls `app_touch_navigation_enable(true)` so swipes and taps drive every
    `MenuLayer`/`ScrollLayer` (the platform doc: swipes still reach the app's own Up/Down handlers).
  - Home action menu (hold Select): `Refresh` (Tasks 6-8 add Undo, Mark everything read…, Log out).

- [ ] **Step 1: Write the failing tests**
  - C: `home_cache` round trip; decode of a version-2 buffer → false; decode of a short buffer →
    false.
  - JS `app.test.js` (fake api/send): `handle({REQ:1, REQ_ID:4})` sends the counts dict then the
    TF dicts, all with `REQ_ID 4`; with no token sends `ERR_CODE 4`; when `api.get` rejects
    `{code:"logged_out"}` sends `ERR_CODE 2`; when it rejects `{code:"unreachable"}` sends
    `ERR_CODE 1`.
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement** the JS, then the C windows (`MenuLayer` with
  `menu_layer_set_click_config_onto_window`; status layer overlays the menu when there is a state
  to show; the inbox handler drops any message whose `REQ_ID` fails `reqid_is_current`).
- [ ] **Step 4: Run tests; `make build-pebble`** compiles with no warnings.
- [ ] **Step 5: Commit** `"Pebble: app shell — settings, login, home, glance, error states"`.

---

### Task 4: Lists, paging, filters and the list action menu

**Files:**
- Create: `pebble/src/c/list_window.c/.h` (one window type for all four list kinds),
  `pebble/src/c/filters_store.c/.h` (persist load/save of `Filters`; first launch = unread only),
  `pebble/src/c/list_menu.c/.h` (the hold-Select `ActionMenu` for lists, Type ▸ submenu)
- Modify: `pebble/src/pkjs/app.js` (`REQ_LIST`), `pebble/src/c/main.c` (route list messages),
  `pebble/src/c/comm.c/.h`
- Test: `pebble/test/js/app.test.js`, `pebble/test/c/test_main.c`

**Interfaces:**
- Consumes: `rowstore`, `reltime`, `filters_header`, `reqid`, `comm`, Task 3 home (type-filter
  labels kept in a watch-side array of up to 16 `{group, label}`).
- Produces:
  - JS `REQ_LIST` with `LIST`, `FILTERS`, `TYPES`, `PAGE` (0 = first), `INDEX` (the resource
    row's index, for `LIST_RESOURCE_ACTIVITY`): activity → `GET /api/smartwatch/activity` with
    `filterQuery`, `limit=20`, `before` = the remembered `next` for page > 0; tasks →
    `/tasks`; resources → `/resources`; resource activity → `/activity` with `type`+`id` split
    from the remembered resource row's id on the **first** colon. Sends one `rowDict` per row
    (indexes continue across pages), then `endDict(count, more)` where `more` = `next !== ""`.
    PKJS remembers each list's rows (index → row) for later detail/action requests, replacing
    them when page 0 is requested.
  - `comm_request_list(uint8_t list_kind, Filters f, uint16_t page, uint16_t resource_index)`.
  - List window: header = `filters_header(...)` (resource activity: the resource's title);
    rows draw title (bold + a dot when `RF_UNREAD`) and `"<sub> · <age>"`; reaching the last
    loaded row with `more` requests the next page; `rowstore_full()` → final row
    `"Showing the newest 100"`; empty → `"Nothing unread"` with unread only on, else
    `"Nothing here"`.
  - Buttons per the spec: Up/Down `window_single_repeating_click_subscribe(…, 100, …)` moving the
    selection with `menu_layer_set_selected_next`; `window_multi_click_subscribe(BUTTON_ID_UP/DOWN,
    2, 2, 0, true, …)` for the double clicks (wired in Tasks 6-7; here they only vibrate);
    Select opens (Task 5); `window_long_click_subscribe(BUTTON_ID_SELECT, 500, …)` opens the
    list action menu.
  - List action menu: `Unread only ✓`, `Humans only ✓`, `Type ▸` (groups from home's type
    filters, each item a ✓ toggle, plus `Clear filter`), `Jump to top`, `Refresh`. Toggling a
    filter saves it (`filters_store`) and reloads page 0. (Undo and Mark all read items arrive in
    Tasks 6-7; Open on desktop / Switch cmux for the highlighted row in Task 8.)

- [ ] **Step 1: Write the failing tests**
  - JS: `REQ_LIST` activity page 0 with `FILTERS 1, TYPES 0` calls `GET /api/smartwatch/activity`
    with `{unread_only:"1", limit:"20"}` and sends N rows + `END_MORE 1` when `next` is non-empty;
    page 1 passes `before` = the previous `next`; resource activity for remembered row id
    `"slack:C1:123.4"` queries `type=slack&id=C1:123.4`; a late page-0 request replaces the
    remembered rows (indexes restart at 0).
  - C: `filters_store` is not host-testable (persist); instead test a pure
    `filters_default()` → `{bits: FB_UNREAD_ONLY, types: 0}` and `filters_toggle_type(&f, 3)`
    flips bit 3.
  - Review Focus: a host test of the list dispatch function `list_accepts(uint32_t req_id)` (in
    `reqid.c`): after a new request, a row message carrying the previous id is rejected.
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests; `make build-pebble`.**
- [ ] **Step 5: Commit** `"Pebble: lists, paging, filters and the list action menu"`.

---

### Task 5: Details — event, task and resource

**Files:**
- Create: `pebble/src/c/detail_window.c/.h` (a `ScrollLayer` with title, sub · age, body)
- Modify: `pebble/src/pkjs/app.js` (`REQ_DETAIL`, `REQ_ACTION` for read/unread),
  `pebble/src/c/list_window.c` (Select), `pebble/src/c/comm.c/.h`, `pebble/src/c/main.c`
- Test: `pebble/test/js/app.test.js`

**Interfaces:**
- Consumes: Task 4's remembered rows in PKJS (by list kind + index).
- Produces:
  - Select on a row: activity row with `RF_TASK` → task detail of its `task_id`; other activity
    row → event detail (`GET /event?id=`); task row → task detail (`GET /task?id=`); resource row
    → a resource-activity list (Task 4) titled with the resource's title.
  - JS `REQ_DETAIL` (`LIST`, `INDEX`) → `detailDict`: title, sub, body (event body; task
    description + `"\n\nSubtasks <done>/<total> · <n> blocked"` when present + links one per
    line), `DETAIL_FLAGS` (row flags).
  - Event detail: Select toggles read/unread → `REQ_ACTION` with `ACTION ACT_READ` /
    `ACT_UNREAD` (`POST /event-read|event-unread {id, ts: mark_ts}`); the reply is a
    `toastDict("Marked read"|"Marked unread", undoable)` plus an updated `DETAIL_FLAGS`; the row's
    unread state updates in the list too. Slack rows (`kind S`) and rows without `RF_CAN_MARK`
    ignore Select (short double vibe).
  - Errors on a mark show the server's message in the toast (Task 6 draws toasts; until then a
    plain status line).

- [ ] **Step 1: Write the failing tests** (JS): an activity row with `task_id 7` asks
  `GET /task?id=7`; `REQ_ACTION ACT_READ` on row 2 posts `/event-read` with that row's `id` and
  `mark_ts`, and sends a `TOAST_TEXT "Marked read"` with `TOAST_UNDO 1` when the reply has
  `undo`; a 409 sends `TOAST_TEXT` with the server message and `TOAST_UNDO 0`.
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests; `make build-pebble`.**
- [ ] **Step 5: Commit** `"Pebble: event, task and resource details; read/unread toggle"`.

---

### Task 6: Toast and undo

**Files:**
- Create: `pebble/src/c/toast.c/.h` (a two-line overlay at the bottom of the top window, with a
  bar that empties over the undo window), `pebble/src/c/confirm_dialog.c/.h` (a small
  "question + ✓ on Select, Back cancels" window, reused by Task 7's simple case and by undo)
- Modify: `pebble/src/pkjs/app.js` (remember the last `undo`; `REQ_UNDO`),
  `pebble/src/c/list_window.c`, `detail_window.c`, `home_window.c`, `list_menu.c`
- Test: `pebble/test/js/app.test.js`

**Interfaces:**
- Produces:
  - `toast_show(const char *text, bool undoable)` — draws `text` and, when undoable,
    `"▲▲ to undo"` with the bar; follows window pushes/pops (it re-attaches to the new top
    window); hides itself after 10 s (undoable) or 2 s (not).
  - `toast_undo_pending() → bool` (true while the 10 s window is open).
  - Double-click Up anywhere: pending → `confirm_dialog_show("Undo: <toast text>?", cb)` → on ✓
    `REQ_UNDO`; not pending → `vibes_double_pulse()` only.
  - Action menus (home, list, detail) gain a first item `"Undo: <toast text>"` while pending,
    which undoes at once (no confirmation).
  - JS `REQ_UNDO` → `POST /undo {id}` with the remembered undo id → toast `"Undone"`, or on 409
    `"Couldn't undo: it changed since"` (for a multi-entry undo the server's message, which names
    the count), on 410 `"Too late to undo"`; then the current list is reloaded (page 0).
  - A new mark replaces the remembered undo.

- [ ] **Step 1: Write the failing tests** (JS): after a mark reply with `undo {id:"u1"}`,
  `REQ_UNDO` posts `{id:"u1"}` and sends `TOAST_TEXT "Undone"`; a 409 sends the "Couldn't undo"
  text; a second mark replaces `u1` with the new id; `REQ_UNDO` with nothing remembered sends
  `TOAST_TEXT "Nothing to undo"`.
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement** (JS, then C).
- [ ] **Step 4: Run tests; `make build-pebble`.**
- [ ] **Step 5: Commit** `"Pebble: toast and undo"`.

---

### Task 7: Mark all read — preview, confirmation, confirm

**Files:**
- Create: `pebble/src/c/markall_window.c/.h` (the confirmation: header `"Mark N read?"`, the
  summary line, the listed rows, `"and N more"`, the kept/Slack lines, an `ActionBarLayer` with
  ✓ beside Select)
- Modify: `pebble/src/pkjs/app.js` (`REQ_PREVIEW`, `REQ_CONFIRM`), `list_window.c`,
  `detail_window.c`, `home_window.c`, the action menus
- Test: `pebble/test/js/app.test.js`

**Interfaces:**
- Produces:
  - Scope by screen (spec "Scope by screen"): home → `{kind:"all"}`; activity →
    `{kind:"activity", humans_only?, types?}` from the list's filters; resource activity →
    `{kind:"resource", type, id, …filters}`; event detail → `{kind:"resource"}` of its resource
    (unfiltered); tasks list → `{kind:"tasks"}`; task detail → `{kind:"task", task_id}`.
  - Entry points: double-click Down (any screen) and the action menus' `"Mark all read…"`
    (home: `"Mark everything read…"`; event: `"Mark resource read…"`; task/resource:
    `"Mark its activity read…"`).
  - JS `REQ_PREVIEW` (`LIST`, `INDEX`, `FILTERS`, `TYPES`) → `POST /mark-all/preview` →
    `total == 0` → `toastDict("Nothing unread here", false)`; else `confirmDict` (`CONFIRM_TOTAL`,
    `CONFIRM_SUMMARY`, `CONFIRM_MORE`, `CONFIRM_KEPT`, `CONFIRM_SLACK`), then the rows as
    `rowDict`s under `LIST_CONFIRM`, then `endDict`; PKJS keeps the `token`.
  - Confirmation lines: `"Filters keep <kept> unread."` only when `kept > 0`;
    `"Slack messages stay unread."` only when `slack_kept > 0`.
  - Select → `REQ_CONFIRM` → `POST /mark-all {token}` → `vibes_short_pulse()`, toast
    `"Marked <marked> read"` with undo when the reply has `undo` (a reply with `error` shows
    `"<marked> marked; some failed"`), pop the confirmation, reload the list. Back cancels.
    A 410 → toast `"That preview expired"`.

- [ ] **Step 1: Write the failing tests** (JS): from a filtered activity list
  (`FILTERS 3, TYPES bit for pr.ci`) the preview body is `{kind:"activity", humans_only:true,
  types:["pr.ci"]}`; from resource activity of `"pr:o/r#1"` → `{kind:"resource", type:"pr",
  id:"o/r#1", …}`; `total 0` → the "Nothing unread here" toast and no `CONFIRM_*`; a preview with
  `kept 5, slack_kept 2` sends `CONFIRM_KEPT 5`, `CONFIRM_SLACK 2`; `REQ_CONFIRM` posts the kept
  token; a 410 sends "That preview expired".
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests; `make build-pebble`.**
- [ ] **Step 5: Commit** `"Pebble: mark all read with a confirmation"`.

---

### Task 8: Open on desktop, Switch cmux, log out, hand-off

**Files:**
- Modify: `pebble/src/pkjs/app.js` (`ACT_OPEN_DESKTOP`, `ACT_CMUX`, `REQ_LOGOUT`), the action
  menus (`list_menu.c`, detail and home menus), `pebble/README.md`,
  `docs/reverse-engineering/pebble-platform.md` (anything learned while building),
  `docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md` (milestones 2-5 status)
- Test: `pebble/test/js/app.test.js`

**Interfaces:**
- Produces:
  - Menu items `"Open on desktop"` and `"Switch cmux"` on event and task details, for the
    highlighted list row, and in a resource-activity list for the resource itself
    (`"Open resource on desktop"`, `"Switch cmux to resource"`); `"Switch cmux"` only when home's `cmux` was true **and** the
    item's `RF_CMUX` flag is set.
  - JS: the item is `{kind, id}` from the remembered row — activity row → `{kind:"event", id}`
    (a row with `task_id` → `{kind:"task", id:String(task_id)}`), task row → `{kind:"task"}`,
    resource row → `{kind:"resource", id: row.id}` — posted to `/open-desktop` or
    `/cmux-switch`; toast `"Opened on desktop"` / `"Switched to <workspace>"`, or the server's
    error message.
  - Home menu `"Log out"` → `REQ_LOGOUT` → PKJS forgets the token → `ERR_NOT_CONFIGURED` state.
  - `pebble/README.md`: how to install, configure, the button map, and an **on-wrist checklist**
    the user runs (one line each, with the expected result): first launch shows "Open worktree's
    Settings…"; settings + password logs in and Home fills; Activity shows unread only; toggling
    Humans only filters CI; Type ▸ CI filters; event detail Select marks read, toast offers undo;
    double-click Up asks then undoes; double-click Down on Activity shows the confirmation with
    the right count and marks; Tasks and Resources open; a resource opens its activity; Open on
    desktop opens the browser on the Mac; Switch cmux (if in cmux) switches; Back from a loading
    list never shows its rows elsewhere; airplane mode shows cached home with "as of …"; revoking
    the watch in the web UI's Devices tab shows "Logged out…" on the next request.

- [ ] **Step 1: Write the failing tests** (JS): open-desktop on an activity row with `task_id 9`
  posts `{kind:"task", id:"9"}`; on resource row `"slack:C1:123.4"` posts `{kind:"resource",
  id:"slack:C1:123.4"}`; a cmux 409 shows the server's message; `REQ_LOGOUT` removes `token`.
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Full verification** — `node --test pebble/test/js/`, `make -C pebble/test/c`,
  `make build-pebble` (no warnings; note the RAM report), and confirm the CI workflow file runs
  all three (`act` is not available; read the YAML carefully).
- [ ] **Step 5: Docs and commit** `"Pebble: open on desktop, switch cmux, log out; README and
  on-wrist checklist"`.
