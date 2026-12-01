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
