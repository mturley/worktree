# The mac app's full window

Design doc. 2026-12-04.

Extends `2026-10-29-mac-menu-bar-design.md`, which covers the status item,
its popover and the `/mini` page. That design holds, with **one part
withdrawn**: the dropdown's host window changes from `NSPopover` to a
nonactivating `NSPanel` (see Design), so that clicking the menu bar icon can
no longer raise a full window. Everything the dropdown *does* — the `/mini`
page, the unread icon, the per-mode sizes, the grip, the Esc rules, the
offline view — is unchanged, and the manual checklist exists to prove it.

## Superseded in part — 2026-12-09

This document records what was designed and approved on 2026-12-04. It is kept
as that record rather than rewritten to match what shipped. Two of its
decisions were **reversed after implementation, at the user's request**, while
he was hand-testing the finished branch:

1. **The anti-goal "A permanent Dock icon. With no window open the app must be
   as dockless as it is today" no longer holds**, and neither does "Launch
   stays dockless: `LSUIElement`, `.accessory`, no window" under *Activation
   policy and the app menu*. He asked for the app to open a window and appear
   in the Dock when it is launched by hand, and for a click on the Dock icon to
   open a window when none is open. The second is impossible while the app
   drops back to `.accessory` — with no window there is no Dock icon to click —
   so the app now **stays `.regular` once it has shown a window in a session**.
   A launch by the LaunchAgent stays silent and dockless, which the agent now
   signals with an `--at-login` argument.

2. **The app has its own icon**, which this document never called for. It is
   *drawn* from `StatusIcon.swift`'s existing `monogramPath` and
   `faviconPurple` — the same data `TestMonogramMatchesFavicon` pins to
   `ui/public/favicon.svg` — rather than converted from the SVG, because no
   rasteriser exists on the machine and drawing it keeps the icon from drifting
   from the favicon without a test failing.

What did **not** change: clicking the menu bar icon still never raises or
activates a window. That is what the nonactivating-panel work exists for, and
it is the reason the activation call was deleted from the dropdown's show path.

The current behaviour is described in `docs/web-ui-architecture.md`, which is
the live reference. Where this document and the code disagree, the code and
that doc are right and this paragraph says why.

## Intent and why

Mike's working surface for worktree is **one pinned browser tab**, usually in
follow-cmux mode so it tracks whatever workspace he is in. The menu bar
dropdown is good for triage, but every "Open in full UI" from it calls
`window.open(..., "_blank")` and spawns a **new tab**. The result is a drift of
near-duplicate tabs instead of landing in the surface he already has.

He considered having the menu bar retarget the last-active *browser* tab and
concluded a window the app itself owns is the better answer — the app can
steer a window it owns, and "last focused window" is only knowable from
inside.

So: the mac app grows a dedicated window hosting the **full** web UI, and the
menu bar's full-UI actions **steer** that window rather than multiplying tabs.

## Goals

- A window in the mac app hosting the full web UI (the app at `/`, not `/mini`).
- The status item menu's "Open full UI", the `/mini` header's "Open full UI"
  button, the modals' "Open in full UI" buttons and Cmd+click on an event or
  task row all **navigate the last-focused full window in place**, creating one
  if none is open.
- Back and forward controls in the window's chrome, covering both steers from
  the menu bar and ordinary clicks inside the page.
- An explicit "New window" for when a second window is wanted.
- An "Open in browser" control in each window's chrome.
- Login is shared with the dropdown: a window never asks Mike to log in again.
- **Clicking the menu bar icon never brings a window forward.** Only "Open
  full UI" and a steer raise one. This is why the dropdown's host changes (see
  Design); Mike asked for it fixed properly rather than accepted.
- Notifications are delivered by the app itself, so a window is a complete
  surface rather than one that depends on a browser tab being open.
- Setup, README, architecture doc and code comments call it the **mac app**,
  not the "menu bar app".

## Non-goals

- **No change to follow-cmux logic.** Mike's call, explicitly: a steer that
  moves a follow-mode window to worktree X *should* also switch cmux to X, and
  two windows are both allowed to follow. The existing two-way sync is left
  alone.

  **Known consequence, accepted.** `CmuxFollower`'s location effect ends
  `if (from !== null) setFollow(false)` — with **Two-way sync off**, any
  navigation off a worktree page the follower did not itself initiate turns
  following off, and a steer is exactly that. So with two-way off, a steer
  silently stops the window following. Mike was shown this and chose to leave
  follow-cmux alone rather than teach it about steers (which would have meant
  an `expectedRef`-style hand-off from the page hook). Do not "fix" this in
  passing: it is a decision, not an oversight.
- No tabs inside a window. Multiple windows is the whole mechanism.
- No new web UI features, with two accepted exceptions below: making
  `SettingsProvider` react to location changes, and the native notification
  path. Otherwise the window hosts the existing full app unchanged.
- No session restore: windows do not reopen at launch, and a new window opens
  the home page.
- The dropdown is not redesigned, reskinned or made optional. Its **host
  window** is replaced, which is a means to the "never raises a window" goal,
  not a licence to change how it looks or behaves.
- The browser is not cut off: "Open in browser" stays in every window.
- No change to how the app is distributed: still built locally by `worktree
  setup` with plain `swiftc`, still ad-hoc signed, no Developer ID, no
  notarization, no installer.

## Anti-goals

These would make the work a failure even if every goal above were met.

- **A steer that reloads the web view.** If clicking a notification blanks the
  window and reassembles the React app and its `/api/stream` connection, the
  window stops being a surface you keep and becomes one you re-open — which is
  the problem this is meant to solve.
- Being asked to log in in the window.
- Any regression in the popover's unread icon. Its web view and the
  `UnreadWatch` backstop must keep running untouched while windows come and go.
- External links (PR, Jira, Slack) opening **inside** an app window instead of
  the real browser.
- A permanent Dock icon. With no window open the app must be as dockless as it
  is today.
- **A steer that destroys work.** Replacing a page that has a half-written
  review comment, work log or task edit in it, without asking.
- **A window that silently swallows notifications.** If a window claims a
  notification it cannot actually show, the server stops trying other tabs and
  the notification is simply lost. Claiming must mean delivering.

## Constraints

- Plain `swiftc`, no Xcode project; source embedded from `internal/macapp/app/`
  and hashed by `macapp.SourceHash`, which is what makes `worktree setup`
  rebuild. New `.swift` files are picked up automatically by `copySwift`.
- There is **no Swift test harness** in this repo and this design does not add
  one. Go-side changes (setup, rename, migration) and frontend changes get
  tests; the Swift window behaviour is verified by hand against the checklist
  at the end, as the existing app is.
- The bridge is page→app only today: a `WKScriptMessageHandler` named
  `worktree` (`ui/src/lib/macBridge.ts`). This design adds the first app→page
  direction.
- `Info.plist` sets `LSUIElement`; `main.swift` sets `.accessory`. An
  `LSUIElement` app may still call `setActivationPolicy(.regular)` at runtime —
  that is the supported way to launch dockless and show a window later.
- There is no nib, so there is no app menu at all today. A window with text
  fields needs one built in code, or Cmd+C/V/W/N and even Cmd+Q do nothing.
- `internal/macapp/macapp_test.go` holds `ServerURL` against
  `config.DefaultHTTPPort`, and `LaunchAgentPlist` against `LoginItem.swift`.
  `TestUninstallCoversEverySetupStep` covers the setup plan.

## Approaches

Four were considered.

**1. A browser window in app mode** (`open -na "Google Chrome" --args
--app=http://127.0.0.1:8475`). Cheapest by far, and it fails on the why: the
app cannot steer a window it does not own, "last focused window" is not
knowable, and the behaviour depends on which browser is installed. Rejected.

**2. Back/forward rendered inside the page.** Rejected: WebKit already keeps a
per-web-view back-forward list, and window chrome is where those buttons
belong. Reimplementing them in React would duplicate history state badly.

**3. `NSWindowController` + `WKWebView` per window, steering by reloading**
(`webView.load(url)` on the front window). Simple, adds no bridge direction.
But it trips anti-goal #1 directly: every steer tears down the React app and
reconnects the stream.

**4. `NSWindowController` + `WKWebView` per window, steering by navigating the
page in place** — a new app→page channel (`evaluateJavaScript` into a small
hook the page exposes) turning a steer into a wouter navigation, so the app,
the stream and follow-cmux state all stay live. Falls back to `load` when the
window has not finished loading yet.

**Chosen: 4.** It is the difference between a window you keep and a window you
re-open, and the extra machinery is one bridge direction. Its one real unknown
was spiked first (below).

### Spike evidence (2026-12-04, throwaway, deleted)

Approach 4 rests on `pushState` entries reaching `WKWebView.backForwardList`,
without which the toolbar would cover clicks but not steers. A throwaway Swift
+ `WKWebView` build against a toy page confirmed all of it:

```
after pushState #2   current=/worktree/b?x=2
   canGoBack=true  canGoForward=false
   backList=["/index.html", "/worktree/a?x=1"]

--- webView.goBack() ---
   current=/worktree/a?x=1   canGoBack=true canGoForward=true
   page log = [push:/a, push:/b, popstate:/worktree/a?x=1]
```

So: `pushState` entries land in `backForwardList`; `canGoBack`/`canGoForward`
track them; `goBack()`/`goForward()` fire `popstate` **in-page with no network
reload**, which is what wouter's `useBrowserLocation` listens for. One
mechanism covers steers and clicks, and the page needs no knowledge of which
it was. `evaluateJavaScript` as the app→page channel worked.

**Not proven, and the builder must not assume it:** whether KVO on `canGoBack`
fires for a `pushState` entry. Apple documents the property as observable,
which is not the same as proving it under `pushState`. Observe it, and *also*
re-read both flags after every steer and every navigation delegate callback,
so a quiet KVO leaves the toolbar correct anyway.

## Design

### Windows

A new `FullWindow` (`NSWindowController`) per window, each owning a
`WKWebView` on the server origin, and a `WindowManager` holding them in
most-recently-focused order.

- The web view uses the **default** website data store
  (`WKWebViewConfiguration()`'s default, persisted under
  `~/Library/WebKit/<bundle id>` — `macapp.Paths.WebKitData`). That is the same
  store the popover uses, which is what makes the login cookie shared. It must
  not be a non-persistent store.
- MRU order is maintained from window focus notifications, not from creation
  order. The front-most full window is the steer target; a window becoming key
  moves it to the head.
- First window: `setFrameAutosaveName`, so its size and position persist.
  Additional windows cascade from the front one. *(My call — he asked for
  multiple windows but said nothing about their geometry.)*
- Closing a window releases it from the manager. The app does not quit with
  its last window; the status item is still the app's centre.

### Activation policy and the app menu

- Launch stays dockless: `LSUIElement`, `.accessory`, no window.
- Opening the first window switches to `.regular` (Dock icon, app switcher,
  app menu). Closing the last switches back to `.accessory`.
- A main menu is built in code, since there is no nib: App (About, Quit),
  File (New Window ⌘N, Close Window ⌘W), Edit (Undo/Redo/Cut/Copy/Paste/Select
  All), View (Reload ⌘R, Back ⌘[, Forward ⌘]), Window (standard).
- Edit items use the **standard first-responder selectors** with a nil target,
  so they route into the web view. Hand-rolling copy/paste would break text
  fields subtly.

The app **never calls `NSApp.activate`**. See the next section: that call is
removed outright, so nothing about opening the dropdown brings a window
forward.

### The dropdown's host changes from `NSPopover` to a nonactivating panel

**Why this is in scope at all.** `togglePopover` calls
`NSApp.activate(ignoringOtherApps: true)` so the dropdown can be typed into.
Once the app is `.regular` with a window open, that activation also pulls the
full window in front of whatever Mike is looking at — which he does not want,
and "Open full UI" already gives him an explicit way to raise it. Mike asked
for this fixed properly even at higher cost.

Keyboard events go to the key window of the **active** application, so an
`.accessory` app that is never activated can receive nothing — which is why
the activation is there, and why it is needed for **all** key input in the
dropdown, not just the login form the code comment mentions: the search field,
`U`/`R`//`, and every text field in the task modal it mounts
(`DescriptionSection`, `BlockerPicker`, `LinkPicker`). "Activate only when
typing is needed" therefore means "always", and is not an option.

`NSPanel` with `.nonactivatingPanel` is the one AppKit construct that takes
key input while its application stays inactive, so the dropdown moves onto
one. **Spiked, 2026-12-07** (throwaway, deleted), measuring the global
front-to-back order from `CGWindowListCopyWindowInfo` and using a real cmux
window as the marker:

| Mechanism | panel key? | full window raised? |
|---|---|---|
| `activate(ignoringOtherApps: true)` — today | yes | **yes**, cmux fell behind it |
| `orderFront` only | no | no |
| `orderFront` + `makeKey()`, no activation | **yes** | **no**, cmux stayed in front |

With `orderFront` + `makeKey()` the page received `["u","r","/"]` from real
posted key events with no click first, `document.hasFocus()` was true, and the
full window never moved. Verified under **both** `.accessory` and `.regular`
policies, since activation semantics differ by policy. So the hotkeys and
typing work the instant the dropdown opens, exactly as they do today, and no
extra click is introduced.

The ship configuration:

- `NSPanel` subclass overriding `canBecomeKey` to return true — a borderless
  window declines key status otherwise.
- `styleMask: [.nonactivatingPanel, .borderless]`, `level = .popUpMenu`,
  `hidesOnDeactivate = false`, `isOpaque = false`, clear `backgroundColor`,
  `hasShadow = true`.
- `becomesKeyOnlyIfNeeded = false`. Both values measured identically; false is
  the simpler intent (any click gives key status).
- The popout look is **drawn, not inherited**: an `NSVisualEffectView` with
  `material = .popover` and a corner radius, with the web view inside it. The
  spike's titlebar and stoplights came from `.titled`/`.closable` used for
  convenience and are not needed — Mike specifically wants the popout look
  kept.
- Shown with `orderFront` + `makeKey()`; `NSApp.activate` is **deleted**.

**What this costs.** `NSPopover` was providing positioning against the status
button, click-away dismissal and content sizing; each has to be rebuilt on a
panel the app owns — positioning under the status item's screen rect,
dismissal on click-outside or on resigning key, and setting the panel's frame
where `popover.contentSize` was set. This enlarges the project, which Mike
accepted explicitly.

**What this removes.** Both current Esc guards exist solely to fight
`NSPopover`'s own Esc handling: `popoverShouldClose`'s key-down inspection,
and `DropdownWebView` swallowing the `cancelOperation:` that WebKit hands back
asynchronously. A panel the app owns has neither behaviour, so Esc becomes
just "the page asked us to close" (`close`) plus the setting. Expect this
section of the app to get *simpler*, not more complex.

**The anti-goal still applies.** "No regression in the popover" was written
when the popover was untouched; it now means the dropdown must come out of
this behaving identically — same sizes per mode, same grip, same Esc rules,
same offline view, same unread icon — with only its host window changed. It
has no test harness, so the manual checklist carries it.

### Window chrome

An `NSToolbar`: Back, Forward, Reload, and **Open in browser** (hands the
window's current URL to `NSWorkspace`, leaving the window as it is).

Back/forward enablement comes from `canGoBack`/`canGoForward`, refreshed by
KVO *and* after every steer and navigation callback (see the spike note).

### Steering

`WindowManager.steer(to:)` takes a server-relative path:

1. Pick the MRU head; create one if none is open (and bring the app forward).
2. **Feature-detect the hook**, do not infer it from the load state
   *(my call)*: `evaluateJavaScript` a probe returning whether
   `window.__worktreeNavigate` is a function, and navigate through it only if
   so. "Has finished loading the server origin" is also true of the **login
   page** and of a window whose `OfflineView` is up over a blanked web view
   (`LoginPage` and `ServerUnreachable` sit above `FullApp` in `App.tsx`), and
   neither has the hook — a steer aimed at the load state would vanish.
3. Otherwise `webView.load` the URL. That covers a booting, logged-out or
   offline window, each of which then lands on the steered URL once it
   recovers.
4. **Raise the target** *(my call)*: deminiaturize and
   `makeKeyAndOrderFront`. A steer is an explicit action, so it must produce a
   visible landing; an MRU head that is minimised is still the right target
   (it is the window Mike last used), and a steer that appeared to do nothing
   would be worse than a Space switch. No filtering of the MRU list by
   visibility or Space.

Page side: a small module exposing a `window.__worktreeNavigate(path)` hook
wired to wouter's navigate, installed by a hook mounted in the **full** app
only (`App.tsx`), never in `MiniApp`. It must navigate via `pushState` (what
wouter already does) so the entry reaches the back-forward list.

Mount it **inside the `Router`**, so it navigates through `useHomeLocation`
and every steered target runs through `withHomeParam` *(my call)*. A steer
then behaves exactly like clicking a link in the window, keeping the `home=`
param that survives a cmux pane restore; the raw browser navigate would drop
it, making steers subtly different from clicks for no gain.

The callers that steer: the status item menu's "Open full UI"; the `open`
bridge message; and the `createWebViewWith` path for a server-origin
`target=_blank` (a new window is the natural answer there).

"More settings in web UI" also steers, to `/?settings`, and is relabelled
**Settings** — "in web UI" stops being true.

For that to work, `SettingsProvider` must **react to location changes**
instead of reading `?settings` once in a mount-time `useEffect` and
`replaceState`-ing it away (`ui/src/components/settings/SettingsContext.tsx`).
As written, a steer into an already-open window would open nothing at all,
making the menu item a silent no-op — worse than today. Mike chose this over
the cheaper alternatives (reloading for that one item, or leaving it opening
the browser). Keep the drop-the-param-after-opening behaviour so a reload
still does not reopen the modal. `?task=` needs nothing: `TaskModalProvider`
already reads it reactively through `useRawSearch`.

### A steer never destroys work

A steer to a different worktree unmounts that page, and the worktree route is
keyed on path, so a half-written review comment, work log or task edit would
go without a word. `CmuxFollower` already refuses to do this — it prompts
instead — and a steer reuses the same guards: `hasUnsavedChanges()` and
`modalOpen()` from `ui/src/components/CmuxFollower.tsx`.

- The navigate hook checks both before navigating. Clear → navigate.
- Otherwise it prompts, in the same shape as the follower's prompt ("Unsaved
  changes" / "A modal is open"), offering to go anyway or stay put.
- Declining leaves the window exactly where it is. The steer is **dropped**,
  not queued: a steer is a response to something Mike just clicked, and
  applying it later, out of context, would be its own surprise.
- Unlike the follower's prompt, declining must **not** touch the follow-cmux
  setting — that prompt turns following off because the next switch would
  otherwise ask again, which does not apply here.

`modalOpen()` ignores the follower's own prompt via a `data-` attribute; the
steer prompt needs the same treatment so the two can never see each other as
"a modal is open".

### The `open` bridge message

Worth correcting an assumption made early in the conversation: the `open`
message does **not** need to learn to tell full-UI links from external ones.
Every `openExternal` call site today (`OpenInFullUiButton`,
`useModifierOpen`'s Cmd+click, `useMiniLocation`, `MiniPage`'s "Open full UI")
passes a **server-origin** path. External PR/Jira/Slack links are plain links
and travel through `decidePolicyFor`/`createWebViewWith` to `NSWorkspace`
instead; they never go through this message.

So `open` becomes "take me to the full UI" and the app routes it to
`WindowManager.steer`. The app still **checks the origin** and sends anything
not on the server origin to `NSWorkspace`, because the message is a
general-purpose channel and a future caller should not be able to put a
third-party URL inside an app window. `openExternal`'s name no longer
describes what it does and should be renamed to say "open in the full UI".

With no mac bridge (an ordinary browser), `openExternal` keeps opening a new
tab exactly as it does now.

### Message routing is per-web-view

`userContentController(_:didReceive:)` must route on `message.webView`
identity, because the two surfaces do not send the same things.

An earlier draft of this document claimed the full app sends no popover
messages, "they are mounted in `MiniApp` only". **That is wrong.** `App.tsx`
posts `unreachable` and `LoginPage.tsx` posts `login`, and both are shared by
the full app, so a window sends them too. Do not write a test asserting
otherwise.

So, deliberately:

- **Popover only** — `view`, `close`, `unread`, `ready`. These control the
  dropdown's size and the unread icon. A window must not be able to resize the
  dropdown or move the icon, and the app drops them from any other web view.
- **Any web view** — `login` and `unreachable`. They are true statements about
  the one shared server, so a window noticing the server is down or showing
  the login page is information the icon should reflect. Accepting them is the
  deliberate choice over dropping them.

### Navigation policy in a window

The inverse of the popover's rule, which pins it to `/mini`:

- Same-origin → allow (this is the full app; it navigates).
- Other `http`/`https`/`mailto` → `NSWorkspace`, cancel.
- Anything else → cancel.

### Offline

A window reuses `OfflineView` and the existing `ServerWatch`, whose `onUp`
fans out to the popover and every open window rather than driving the popover
alone.

### Notifications delivered natively

Mike's call, and the largest piece of newly-added scope. Without it the window
cannot replace his pinned tab: a `WKWebView` has no `Notification` API, so
`showBrowserNotification` returns false, the window acks `shown: false`, and
the server moves on to another tab (`internal/webui/tabs.go`). Clicking a
notification to land in the window — the headline use case — would presuppose
a notification he never got there.

**It rides the existing delivery path**, rather than adding a second one. The
server already pushes a `notification` SSE event to one chosen tab and waits
for `api.tabAck({ notification_id, shown })`, falling through to the next
candidate when `shown` is false. A window keeps all of that; only the *showing*
changes.

- **Asking the app to show it.** The page needs an answer (authorization can be
  denied), and a one-way `postMessage` cannot give one. Register a second
  handler with **`WKScriptMessageHandlerWithReply`**, so the page gets an
  awaitable result straight from `postMessage`. `showBrowserNotification`
  therefore has to stop being a synchronous `boolean` and return a
  `Promise<boolean>`; `useSSE`'s caller already acks asynchronously
  (`void api.tabAck(...)`), so this is a small change at one call site.
- **Delivery.** `UNUserNotificationCenter`, with authorization requested lazily
  on the first attempt rather than at launch — no permission prompt for a
  feature Mike may not use in a given session. Denied or failed → reply false,
  and the server's existing fallback finds another tab or cmux. That fallback
  is why "claiming must mean delivering" is an anti-goal.
- **Clicks route back into the page, not the app.** `openNotificationTarget`
  (`ui/src/lib/browserNotify.ts`) does careful per-param merging — a resource
  notification must not close an open task modal, a task notification must not
  drop the selected resource. None of that should be reimplemented in Swift.
  So the app carries the notification id in the `UNNotificationRequest`'s
  `userInfo`, and on click hands it back to the **originating** window through
  the app→page channel; the page keeps a short-lived id → message map and runs
  `openNotificationTarget` itself. The app raises that window first
  (deminiaturize, `makeKeyAndOrderFront`, activate).
- **The settings UI must tell the truth.** `NotifySwitch`'s `permission()`
  reports `"unsupported"` from `Notification.permission` in a web view, so a
  window would say "this browser can't show notifications" while notifications
  work fine. It needs to read the **app's** authorization status, and its
  enable action must trigger the app's request. Another call on the reply
  channel.

**Settled by spike, 2026-12-07** (throwaway, deleted). The concern was that
`UNUserNotificationCenter` is unreliable for bundles that are not properly
signed, and this app is built with plain `swiftc`. It works — with one
condition that the design must carry.

An ad-hoc-signed `swiftc` bundle (which is what `swiftc` produces on Apple
Silicon) ran the whole path successfully:

```
requestAuthorization granted=true err=nil
center.add err=nil
CLICK RECEIVED actionIdentifier=...DefaultActionIdentifier notification_id=spike-123
```

So authorization, delivery and click routing all work, and `userInfo` survives
the round trip — which is what the "hand the id back to the page" design needs.

**The condition: where the bundle lives.** The identical bundle in
`/private/tmp` failed *instantly*, with no prompt at all —
`UNErrorDomain Code=1`, "Notifications are not allowed for this application".
Copying it to `~/Applications` and registering it with `lsregister` was what
flipped it to a real permission prompt. The installed app already lives in
`~/Applications` (`macapp.DefaultPaths`), so this is satisfied in production —
but a **`make macapp` build in `bin/` will not be able to show notifications**,
and anyone testing that path needs to know it is the location, not the code.

**Also do this, because it is free:** have `build.go` ad-hoc sign the bundle
with the identifier set to the bundle ID
(`codesign --force -s - -i <BundleID>`). `swiftc` derives the ad-hoc signing
identifier from the output filename, so it ships as `WorktreeMenuBar` while
`CFBundleIdentifier` is `me.turley.worktree.menubar`. The spike did not isolate
whether that mismatch matters (location and identifier were changed in
successive steps, and location alone was proven necessary), so matching them
removes a variable for nothing. Note the house rule: a change to `build.go`
alone does not move `macapp.SourceHash`, so touch a file under `app/` in the
same commit or installed apps will not rebuild.

**Distribution stays as it is — ad-hoc signing, no certificate, no
notarization.** Mike's call. macOS keys notification authorization to the
app's signing identity, and an ad-hoc signature's designated requirement is
pinned to the binary's `cdhash`, which changes whenever the app is rebuilt. So
the authorization prompt is expected to reappear after an update, and Mike
accepted that ("prompting for permission once per new install is fine").
Recorded precisely, because it was **not** measured and the real frequency may
be *per rebuild* rather than per install — `worktree setup` rebuilds whenever
`SourceHash` moves, which is many `make install` runs. If it turns out to
nag more than Mike expects, the fix is a stable signing identity (a
self-signed certificate at minimum), not a change here. This is also a second
reason `BundleID` must not change: doing so resets authorization by
definition.

A `make macapp` build in `bin/` is **not** a registered bundle and so cannot
show notifications at all. `devbuild` should say so, and the architecture doc
should record it, or it will read as a code bug later.

### Streams in a hidden window

Registering the `worktree` handler on a window's web view makes
`hasMacBridge()` true in the full app, which via
`lib/backgroundStreams.ts` means its streams **never pause while hidden**.
That is intended here: a minimised follow-cmux window should keep following
and keep its unread state current, and the six-connections-per-host limit that
the pause protects against does not apply to a `WKWebView`. Worth stating
because it is a behaviour change reached indirectly.

### "Mac app", not "menu bar app"

User-facing strings, comments and docs change. The surfaces:

- `internal/setup/macapp.go` — the keep prompt, the install prompt, the
  restart/still-running lines, the uninstall preview lines.
- `internal/setup/setup.go` — the plan preview lines and the no-swiftc hint.
- `cmd/setup.go` — the `--uninstall-mac-app` flag help, and the two
  "menu bar app is …" messages.
- `cmd/unread.go` — the backstop comment.
- `README.md` — the two headings, the setup-step link text, the feature
  paragraph, the `make macapp` comment, the architecture paragraph.
- `docs/web-ui-architecture.md` — the "Mini view and menu bar app" heading
  becomes the mac app, with a new **Full window** subsection covering the
  manager, steering, the bridge direction, activation policy and the streams
  note; the dropdown's host rewritten from `NSPopover` to the nonactivating
  panel (including that `NSApp.activate` is gone and why); a **Notifications**
  subsection; and the two operational gotchas (a `bin/` build cannot show
  notifications; authorization resets when the ad-hoc signature changes).
- `.claude/CLAUDE.md` — the `macapp` bullet in Project Structure.
- Frontend comments naming the menu bar app (`MiniApp.tsx`, `miniMode.ts`,
  `macBridge.ts`, `backgroundStreams.ts`, `useSSE.ts`, `MiniPage.tsx`,
  `HeaderActions.tsx`, `SettingsContext.tsx`, `TaskDetailModal.tsx`,
  `SearchSuggestions.tsx`).

README also needs the window itself documented: what it is, that the menu bar
steers it, New Window, back/forward, Open in browser — plus a
`SCREENSHOT TODO` line for it, matching the convention already used for
`menubar.png`.

The old design doc is left as it stands and cross-linked from this one; it
describes what was built then and is still true of the dropdown, except for
the host-window change recorded at the top of this document.

### Bundle rename and migration

Now that the app shows in the Dock, "Worktree Menu Bar" is the wrong name
there. *(My call, flagged because it is user-visible:)*

- `macapp.AppName` → `Worktree.app`; `CFBundleName`/`CFBundleDisplayName` →
  `Worktree`.
- **`BundleID` and `ExecName` stay as they are.** Changing `BundleID` would
  orphan the WebKit data store and so lose the login cookie — directly against
  an anti-goal — move the LaunchAgent label, **and** reset the notification
  authorization. Changing `ExecName` would break `pgrep -x` against an
  *already running old build* during the very run that upgrades it, and would
  change the ad-hoc signing identifier that `build.go` now pins explicitly.
  Both are invisible to Mike.
- Migration, in setup: an existing `~/Applications/Worktree Menu Bar.app`
  must be treated as "installed" so the run takes the rebuild path (which
  quits and reopens the running app) rather than the fresh-install path, build
  to the new name, rewrite an existing LaunchAgent to the new path, and only
  then remove the old bundle.
- Uninstall must remove **both** names, so an old bundle can never be
  stranded. `TestUninstallCoversEverySetupStep` applies.

## What is left to the builder

- Swift file layout within `internal/macapp/app/` (one file per type is the
  house style there).
- How the panel is positioned under the status item, and how click-outside
  dismissal is detected (event monitor vs. resigning key) — the behaviour is
  specified (match today's `.transient` popover), the mechanism is not.
- Whether `PopoverSize` keeps its name now that there is no popover, and
  whether the resize grip stays an in-content view or becomes a window
  resize.
- Toolbar construction details, icons and labels.
- How MRU order is tracked (notifications vs. delegate callbacks).
- The navigate hook's exact name and module placement, and whether it lives in
  `macBridge.ts` or beside it.
- Whether `ServerWatch` fan-out is a listener list or a small observer type.
- Frontend test placement, following each file's neighbours.

## Verification

- `make test` (Go, scripts, frontend). `internal/webui` needs
  `-timeout 40m`.
- New frontend tests: the navigate hook (installed in the full app, absent in
  `MiniApp`, navigates via pushState, prompts rather than navigating with
  unsaved changes or a modal open, and drops a declined steer); the renamed
  `openExternal`'s two paths (bridge → message, browser → new tab);
  `SettingsProvider` opening on a location change, not only at mount; and
  `showBrowserNotification`'s promise resolving false when the app declines.
- New Go tests: the old-bundle migration decision, and uninstall covering both
  bundle names.
- Both spikes are **done** (2026-12-07): the nonactivating panel and the
  notification path are confirmed, and their results are recorded above. No
  spike remains before planning.
- `make macapp` builds. Note that a `bin/` build **cannot** show
  notifications, so items 13-15 must be checked against an app installed by
  `worktree setup` into `~/Applications`. By hand, against a running
  `worktree ui`:
  1. Dockless at launch, no window.
  2. "Open full UI" from the status menu opens one window, Dock icon appears.
  3. "Open in full UI" from a dropdown modal **steers that same window** — no
     new window, no reload flash; the window's content changes in place.
  4. Cmd+click an event row in the dropdown: same.
  5. Back returns to the previous location; Forward returns; both cover a
     steer as well as an in-page click.
  6. New Window gives a second window; steering targets whichever was focused
     last.
  7. A PR/Jira/Slack link inside a window opens in the real browser.
  8. "Open in browser" opens the window's current location in the browser and
     leaves the window alone.
  9. No login prompt in any window.
  10. Follow-cmux still works in a window, and a steer moves cmux with it —
      **with Two-way sync on**. With it off, a steer stops the window
      following; that is the accepted behaviour, not a failure.
  11. A steer onto a page with an unsaved review comment prompts instead of
      discarding it, and declining leaves the window put.
  12. Settings from the status menu opens the modal both in a fresh window and
      in one already open.
  13. A notification arrives in a window, is clicked, and lands on the right
      worktree with the right resource or task selected — without closing an
      open task modal.
  14. With notification authorization denied, the window acks false and the
      notification still reaches another tab or cmux.
  15. The Notifications settings panel in a window reflects the app's
      authorization, not "this browser can't show notifications".
  16. Close every window: Dock icon goes, dropdown and unread icon still work.
  17. Text fields in a window: Cmd+C/V/A work; ⌘W closes; ⌘Q quits.

  And for the dropdown's new host, which no automated test covers — with a
  full window open, so the app is `.regular`:

  18. Clicking the status item opens the dropdown and **does not** bring the
      full window forward.
  19. Typing works immediately, with no click inside the dropdown first: `/`
      focuses the search, `U` toggles Unreads only, `R` refreshes.
  20. Text entry in the dropdown's task modal (description, blocker picker,
      link picker) accepts keys.
  21. It still looks like a popout: rounded, shadowed, no titlebar or
      stoplights.
  22. Clicking away closes it, as `.transient` did.
  23. Esc still runs the page's `clearAll`, then Tasks → Activity, then
      closes — and respects "Close dropdown on Esc" when off.
  24. Both saved sizes still apply per mode, the resize grip still resizes and
      double-click still resets, and a task opening still widens it.
  25. The offline view still appears when the server goes away, and recovers.
  26. The unread icon still tracks the page and the CLI backstop.
