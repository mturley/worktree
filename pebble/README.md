# worktree for Pebble

A watch app for the **Pebble Time 2** (SDK platform `emery`) that talks to `worktree ui` over
the home network through the bearer-token `/api/smartwatch/*` API. Design:
[`docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md`](../docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md).

**Status: connectivity spike.** What's here runs a series of probes and shows one line per result
on the watch. It proved the whole path works (see the design doc's "What the spike
established"). The real app replaces it in this directory and keeps its UUID, so an installed
spike is upgraded in place.

Before changing anything here, read
[`docs/reverse-engineering/pebble-platform.md`](../docs/reverse-engineering/pebble-platform.md):
what the Pebble app, PebbleKit JS and the SDK actually do. Add to it whatever you learn.

## Layout

```
package.json        app manifest: emery only, LocalNetwork permission, "configurable", messageKeys
wscript             waf build rules (SDK default)
src/c/main.c        the watch: header + scrolling log, buttons, AppMessage
src/pkjs/index.js   the phone: probes, settings page (a data: URL), token storage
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

## Debugging

- `pebble logs --cloudpebble` streams the watch's `APP_LOG` and PebbleKit JS `console.log`.
- For a real debugger: turn on **PKJS Debugger** in the Pebble app's settings (Debug section,
  shown once debug options are on), restart the watch app, then `chrome://inspect` on a computer
  with the phone on USB.

## Protocol

AppMessage keys are the `messageKeys` in `package.json`; the numeric values below live in
`src/c/proto.h` and are mirrored by `src/pkjs/protocol.js` (a test compares them). Every
phone-to-watch message carries `REQ_ID`; the watch drops any that is not the one it waits for
(`reqid.c`). One list row per message.

- Watch to phone: `REQ` (kind) with `REQ_ID`, plus `LIST`, `FILTERS`, `TYPES`, `INDEX`, `PAGE`,
  `ACTION` as the request needs.
  - `REQ` kinds: `REQ_HOME` 1, `REQ_LIST` 2, `REQ_DETAIL` 3, `REQ_ACTION` 4, `REQ_PREVIEW` 5,
    `REQ_CONFIRM` 6, `REQ_UNDO` 7, `REQ_LOGOUT` 8.
  - `LIST` kinds: `LIST_ACTIVITY` 1, `LIST_TASKS` 2, `LIST_RESOURCES` 3,
    `LIST_RESOURCE_ACTIVITY` 4, `LIST_CONFIRM` 5.
  - `ACTION`: `ACT_READ` 1, `ACT_UNREAD` 2, `ACT_OPEN_DESKTOP` 3, `ACT_CMUX` 4.
  - `FILTERS` bits: `FB_UNREAD_ONLY` 1, `FB_HUMANS_ONLY` 2; `TYPES` has bit _i_ set for type
    filter item _i_ (`TF_INDEX`).
- Phone to watch: a row is `ROW_INDEX`, `ROW_TITLE`, `ROW_SUB`, `ROW_TS` (Unix seconds),
  `ROW_FLAGS` (`RF_UNREAD` 1, `RF_CAN_MARK` 2, `RF_CMUX` 4, `RF_TASK` 8; bits 8-15 are the ASCII
  kind letter P, J, S, C, T, L or ?), then `END_COUNT` + `END_MORE` after the last row. Home is
  `HOME_*` counts and one `TF_INDEX`/`TF_GROUP`/`TF_LABEL` message per type filter item; detail is
  `DETAIL_*`; `TOAST_TEXT`/`TOAST_UNDO`; confirmation is `CONFIRM_*`; failures are `ERR_CODE`
  (`ERR_UNREACHABLE` 1, `ERR_LOGGED_OUT` 2, `ERR_HTTP` 3, `ERR_NOT_CONFIGURED` 4) with `ERR_TEXT`.
  `NOW` is reserved for the phone's clock.
- The watch holds no ids: PKJS keeps the rows it sent and the watch names a row by `INDEX`.

## Tests

`make test-pebble` runs `npm run test:js` (Node) and `make -C pebble/test/c` (the pure C units
compiled on the host with the address and undefined-behaviour sanitizers).
