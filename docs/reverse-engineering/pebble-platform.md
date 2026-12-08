# The Pebble platform, as the watch app meets it

How the Pebble mobile app, PebbleKit JS (PKJS) and the SDK actually behave, as verified by reading
the Pebble app's source ([coredevices/mobileapp](https://github.com/coredevices/mobileapp)) and by
running the connectivity spike on real hardware. Official docs live at
[developer.repebble.com](https://developer.repebble.com) (every guide has a `.md` version and
`llms.txt` indexes them); prefer them over developer.pebble.com / developer.rebble.io, which
describe the old (2013–2016) platform.

**Read this before working on `pebble/` or `/api/smartwatch/*`. When you learn something new
about the platform, add it here in the same change**, with how it was verified.

Verified: Pebble Time 2 (`emery`, firmware 4.x) + Samsung Galaxy Z Fold8 (Android), Pebble app
2.x, SDK 4.44, pebble-tool 5.3.0, Dec 2026. iOS is untested.

## Hardware and SDK

- Pebble Time 2 = SDK platform `emery`: 200×228, 64 colors, touch, mic, speaker, RGB backlight,
  128 KB for app code + data, BLE only (no `--serial`).
- Build with `pebble build`; it bundles every `targetPlatforms` entry and `src/pkjs/**/*.js` into
  `build/<directory name>.pbw` (so `pebble/` builds `pebble.pbw`).
- `pebble sdk install <version>` never prompts; it only prints the license text. It downloads
  ~700 MB (core, ARM toolchain, QEMU) to `~/.local/share/pebble-sdk/SDKs/<version>`.
- `pebble sdk list` prints installed **and available** SDKs; to test whether one is installed,
  check its directory (this broke the first CI run).
- pebble-tool 5.3.0 can fail **any** command on a fresh machine with `FileExistsError:
  .../pebble-sdk/oauth_firebase`: its analytics thread and the command both create that
  directory (`firebase_account.py`, `os.makedirs` without `exist_ok`). There is no analytics
  opt-out. `mkdir -p ~/.local/share/pebble-sdk/oauth_firebase` first (CI does). Seen on the
  second CI run, when the SDK came from the cache and nothing else had created the directory.
- The emulator boots in a Claude Code cloud sandbox but the tool can't connect to it
  (`Connection refused`), so test there by building only.
- SDK 4.44 builds every app as **manifest v2** (permissions): the app gets only what
  `usesPermissions` declares; anything else is prompted at first use or refused.

## PKJS runtime (Android)

- **A hidden WebView loaded from `file://`** (`libpebble3/.../js/WebViewJsRunner.kt`), with
  `allowUniversalAccessFromFileURLs`, so cross-origin responses and custom response headers are
  readable (no CORS). The full browser API set is there, `fetch` included. On iOS it is
  JavaScriptCore with `XMLHttpRequest`, `WebSocket`, timers, `localStorage` and little else; use
  `XMLHttpRequest` to stay portable.
- **Lifecycle:** PKJS starts when the watch app starts and stops when it exits. Each launch is a
  fresh JS context. There is no background execution for a watchapp. Only one app's PKJS runs at
  a time. Messages from the watch that arrive before `ready` are held up to 6 s.
- **`localStorage`** is per app (by UUID) and survives launches and phone app restarts. Use
  `setItem`: on Android, writes made by assigning properties are saved only when PKJS stops.
  Verified: the token stored there is still there on the next launch.
- **Debugging:** `pebble logs` shows `console.log`. The Pebble app's **PKJS Debugger** toggle
  (Settings, Debug section) allows `chrome://inspect` over USB; restart the watch app after
  turning it on.

## Networking from PKJS

- **Cookies don't work against our server.** Verified: `POST /api/login` returned 200 (the
  WebView's POST passed worktree's forgery guard), but the session cookie was never sent back
  (next request 401). The `file://` page makes the cookie third-party and `SameSite=Lax`. This is
  why `/api/smartwatch/*` uses `Authorization: Bearer`.
- **User-installed CAs are trusted, cleartext is allowed**
  (`androidApp/src/main/res/xml/network_security_config.xml`). Verified: HTTPS to
  `<mac>.local:8476` with worktree's own CA installed on the phone works.
- **`.local` resolves** (mDNS). Verified: 22 ms to a 401 from the server.
- **Permissions by host** (`libpebble3/.../plugin/PluginNetworkPolicy.kt`): `localhost`,
  `*.local`, `*.home.arpa`, `*.internal`, 10/8, 127/8, 172.16/12, 192.168/16, 169.254/16 and
  100.64/10 (carrier NAT, i.e. Tailscale) need **`LocalNetwork`**; every other host needs an
  `Internet` permission for its domain. Numeric hosts must be plain dotted quads.
- **A refused request** (permission not granted) is answered by the Pebble app itself:
  **HTTP 403, `text/plain`, empty body**. Tell it apart from worktree's 403s by the body.
- **An SSL error** cancels the request: it surfaces as a network error (status 0).
- Latency on the LAN: ~50 ms per request, ~230 ms for the first after launch.

## Settings pages

- The Pebble app shows an app's **Settings only if** the app declares
  `"capabilities": ["configurable"]` or a `configPage` (`libpebble3/.../disk/pbw/PbwApp.kt`).
  Without either, `showConfiguration` never fires. (Bit the spike.)
- Legacy flow: `Pebble.openURL` works only in response to `showConfiguration`, within 10 s. A
  `data:` URL is accepted, so the page can be embedded in the JS. The page returns by navigating
  to `pebblejs://close#<data>`; `webviewclosed` gets it percent-decoded once, as `e.response`.
  Closing with Back fires nothing.
- `LocalNetwork` does not apply to a settings page: it can't reach the server itself. Do network
  work in PKJS.

## Buttons in lists (verified on the watch)

From the SDK 4.44 headers (`pebble.h`, "Clicks" and `window_*_click_subscribe`), confirmed with
kitchen-sink's "List holds" demo (pebble-apps), Dec 2026:

- A button with a long-click handler **ignores its repeat interval**: holding it no longer
  repeats, so a list whose Up/Down take long presses loses hold-to-fast-scroll. (Setups 2 and 3.)
- **Repeating clicks and double clicks coexist**: `window_single_repeating_click_subscribe` plus
  `window_multi_click_subscribe(button, 2, 2, 0, true, …)` keeps fast scrolling and responsive
  single clicks, with the double click as a separate event. (Setup 4. The watch app no longer uses
  double clicks: two quick taps read as one and undid a mark all, so every action is a single click,
  a hold, or an action-menu item.)
- With a long- or multi-click handler on a button, its single click fires on release, not on
  press (it has to wait to tell them apart). In practice it still feels responsive.
- **Back** can't take a long or repeating handler: holding Back always exits the app.
- `menu_layer_set_click_config_onto_window` installs the menu's own config (Select's single and
  long clicks go to `MenuLayerCallbacks`); an app that wants its own Up/Down handlers replaces the
  window's click config and moves the selection itself (`menu_layer_set_selected_next`).
- `app_touch_navigation_enable(true)` opts the app into the system's touch bridge, which turns
  swipes and taps on a `MenuLayer`/`ScrollLayer` into button presses. **Swipes still scroll with
  the app's own Up/Down handlers** (setups 2-4).

## Opening a URL on the phone (verified on Android)

**A running watchapp can't make the phone open a URL.** Confirmed with kitchen-sink's "Open on
phone" demo, Dec 2026: none of the routes opened anything on their own.

- **PKJS `Pebble.openURL(url)` only feeds the settings flow.** It queues the URL
  (`JsRunner.loadUrl`), and the queue is read only while the app waits for a settings page after
  `showConfiguration`; a URL queued at any other time is discarded when Settings next opens
  (`PKJSApp.kt`).
- The hidden PKJS WebView refuses new windows (`onCreateWindow` returns false) and every
  navigation (`shouldOverrideUrlLoading` returns true), so `window.open` and `location.href` do
  nothing.
- **Settings pages have `Pebble.openUrl(url)`** (`ConfigPageBridge.kt`): it shows the user the
  address in a dialog and, if they agree, opens the system browser; it resolves to whether they
  did. http(s) only. So a "settings handoff" works (PKJS saves the URL, the user opens the app's
  Settings, the page offers it), but only after the user goes to Settings themselves.
- A settings page can only load declared `Internet` domains; `LocalNetwork` doesn't apply to it,
  so it can't load the worktree server itself, but `Pebble.openUrl` hands the URL to the browser,
  which can.
- Opening something on the phone unprompted would need an Android companion app. The watch app
  defers "Open on phone" to v3+ for this reason.

## Action menus (from the headers and the build; the glyphs not yet seen on the watch)

- `action_menu_open` shows a menu whose `did_close` fires after it is gone; a hierarchy of
  `ActionMenuLevel`s is the app's to destroy (`action_menu_hierarchy_destroy`), from `did_close`.
  Labels and a level's item count are **not copied or grown**: the menu keeps the label pointers
  (so a formatted label needs storage that lives as long as the menu), and a level made for n
  items is only n items wide. Every item an app may add in one menu must be counted in
  `action_menu_level_create` (worktree: 9 on a list, 4 on a detail or Home).
- An item's action runs **before** the menu closes. An action that opens a window must wait for
  `did_close` (set a flag in the action, act in `did_close`), or the new window is pushed under
  the closing menu. Actions that only send a request (undo, open on desktop, log out) can run at
  once.
- When the menu closes, the window under it gets **`appear`** again (the menu is a window of its
  own; found by the final review's reading of the code, not yet traced on the watch). A window
  that reloads on appear (worktree's do, after an undo or a mark elsewhere) would then send a
  request that displaces the one the menu's action just sent, and that action's answer is
  dropped as stale. worktree's windows skip that reload while the undo's request is out
  (`toast_undo_waiting`), and the undo's answer reloads the window on top instead. The
  confirmation dialog's check (pop, then act) leads to the same appear.
- `✓` (U+2713) and `▸` (U+25B8) in an ActionMenu label render as rectangles on emery (observed on
  the user's watch): the menu font lacks them. `…` (U+2026) renders. So the app's labels read
  `Unread only: On` / `Unread only: Off` and submenus end with `…` (`Type…`, `View…`, `Sort…`);
  the current sort reads `Priority: On`. The toast's arrows and the confirmation's check are drawn
  shapes or a bitmap instead.

## AppMessage

- Keys must be declared in `package.json` `messageKeys` (or be numeric strings); undeclared keys
  are dropped silently. Values: strings, integers, booleans (as 0/1), byte arrays. No nested
  objects (the message is not sent).
- `Pebble.sendAppMessage` fails with "Failed to connect to Pebble" if the watch doesn't accept
  within 5 s, or `nack` without an ack in 10 s. Keep one send in flight and queue the rest.
- A send that fails **mid-answer** (a nack, or "Failed to connect" after a Bluetooth drop) ends
  PKJS's chain of sends, so the rest of that answer (a list's end, the error) never reaches the
  watch; neither does anything once Bluetooth is gone after the request left. The watch needs
  its own timeout: worktree's `comm.c` gives each request 16 s (longer than PKJS's 10 s XHR
  timeout, so a slow server still answers with its own error), restarted by every message of
  the answer until the one that ends it (`reqwait.c`), then tells the receiver
  `ERR_UNREACHABLE`. A request PKJS answers after two XHRs in a row (a list or preview that
  must first fetch the type filters or an event's resource) can outlast it when both are slow.
- Inbox/outbox sizes are set by the watch's `app_message_open`; keep each message small (one list
  row per message). A message larger than the inbox is not delivered at all: the watch's
  `inbox_dropped` fires with `APP_MSG_BUFFER_OVERFLOW` and the app never sees the content, so a
  screen waiting for it hangs unless the dropped handler tells it. worktree opens the inbox at
  min(4096, `app_message_inbox_size_maximum()`) because its largest detail message (255 + 160 +
  2400 bytes of text plus ~7 bytes per tuple) is about 2.9 KB; the old 2048 would drop it.
- A phone-to-watch **answer may be any shape the receiver understands**: worktree answers a
  request that acts (open on desktop, switch cmux, mark) with a toast message and one that fails
  with `ERR_CODE`, both carrying the `REQ_ID`. The inbox hands them to the receiver of the
  current request only, so an action sent from a list displaces that list's own paging request
  (the page's answer is then dropped): the app sends an action only when its list is idle.
- PKJS can **re-answer a request** after the settings page closes (the message just carries the
  old `REQ_ID` again), which is how a login made after "Logged out" fills the screen that
  was waiting. A log out sets that replay up on purpose: it forgets the token, answers
  `ERR_NOT_CONFIGURED`, and the next login re-answers Home under the logout's `REQ_ID`.

## Clock and time zones

From the SDK 4.44 headers (`pebble.h`: `struct tm`, `clock_is_timezone_set`, `time`), not yet
checked on the watch:

- `time(NULL)` is UTC once the phone has set the watch's time zone (`clock_is_timezone_set()`);
  before that the firmware keeps local time in it and gmtime equals localtime.
- `localtime(&t)->tm_gmtoff` is the wearer's offset in seconds east of UTC, DST included (never
  add `tm_isdst` to it). The watch app takes its offset from there (`src/c/watch_time.h`) and
  shifts both a row's `ts` and `now` by it before `reltime_format`, so "Mar 4" is the local
  date. With no time zone set the offset is 0 and dates may be off by a day near midnight.

## App glance

From the SDK 4.44 headers (`app_glance_reload`, `app_glance_add_slice`), not yet checked on the
watch: an app replaces its launcher glance by calling `app_glance_reload(cb, ctx)`; `cb` adds
slices with `app_glance_add_slice`. A slice's `subtitle_template_string` is copied, must be at
most 150 bytes, and is a template (braces are special). `APP_GLANCE_SLICE_NO_EXPIRATION` keeps
it until the next reload. The SDK example reloads from the main window's unload handler.
An app clears its glance by reloading with a callback that adds no slice.

worktree 1.1.0 reloaded the glance after each fresh home; it went stale, since a glance only
changes while the app runs. 1.2.0 sets none, and `main.c` calls `app_glance_reload` with an
empty callback once at launch to remove the one 1.1.0 left. Not yet checked on the watch whether
an empty reload clears the launcher text on emery (on-wrist checklist item 31).

## Action bar beside a MenuLayer (icon strip)

From the SDK 4.44 headers, not yet seen on the watch (the emulator was not available when the
strip was built):

- `ACTION_BAR_WIDTH` is 34 px on emery (30 on most, 40 on chalk/gabbro), leaving 166 of 200 px
  for content. Icons should be at most 28 wide and 18 tall; worktree's are 20x20 white-on-clear
  PNGs like `check.png`. The bar's background is set to black.
- `action_bar_layer_add_to_window` takes the window's click config over, so a window with a bar
  must not call `window_set_click_config_provider*` again: the provider and its context go
  through `action_bar_layer_set_click_config_provider` and `action_bar_layer_set_context`.
  Setting an icon calls the provider again, which is harmless.
- The header describes the bar's provider as the same as a window's (`Clicks` reference), and
  says only that `.raw` handlers cannot be used (the bar needs them for its press highlight). So
  `window_single_repeating_click_subscribe` and `window_long_click_subscribe` are expected to work
  through it, and worktree keeps its Up/Down repeats and the 500 ms Select long click unchanged.
  Not yet confirmed on the watch.
- A `MenuLayer` made narrower than the window and a sibling bar do not interact: the menu draws
  its own highlight inside its frame. Content layers (menu, status line, scroll layer) are
  created `ACTION_BAR_WIDTH` narrower; the toast, which attaches last on the root layer, spans
  the same width so the bar does not cover or cross it.
- `action_bar_layer_destroy` removes the bar from its window; the icon bitmaps belong to the app
  (worktree shares one set, `strip_deinit` at exit).
