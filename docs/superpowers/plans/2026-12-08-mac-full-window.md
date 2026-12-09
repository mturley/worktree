# The mac app's full window — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Grow the macOS menu bar app into a full mac app with dedicated windows hosting the full web UI, which the menu bar *steers* in place rather than spawning browser tabs.

**Architecture:** An `NSWindowController` per window, each with a `WKWebView` on the server origin, held in most-recently-focused order by a `WindowManager`. Steers reach the front window through a new app→page `evaluateJavaScript` channel that performs a wouter `pushState` navigation, so the React app and its `/api/stream` connection stay alive and WebKit's own back-forward list covers steers and clicks alike. The dropdown's host changes from `NSPopover` to a nonactivating `NSPanel` so that opening it never activates the app and never raises a window.

**Tech Stack:** Swift/AppKit/WebKit (plain `swiftc`, no Xcode project), Go (cobra CLI + setup), React/TypeScript/Mantine + wouter, vitest, `go test`.

**Spec:** `docs/superpowers/specs/2026-12-04-mac-full-window-design.md`

## Global Constraints

- **No Swift test harness exists and this plan does not add one.** Swift tasks end with `make macapp` plus named manual checklist items from the spec's Verification section. Go and frontend tasks are TDD.
- `macapp.BundleID` (`me.turley.worktree.menubar`) and `macapp.ExecName` (`WorktreeMenuBar`) **must not change**: the bundle ID carries the WebKit data store (login cookie), the LaunchAgent label and the notification authorization; the exec name is what `pgrep -x` uses to quit an already-running old build mid-upgrade.
- `macapp.AppName` becomes `Worktree.app`; `CFBundleName` and `CFBundleDisplayName` become `Worktree`.
- New `.swift` files under `internal/macapp/app/` are picked up automatically by `copySwift` and change `macapp.SourceHash`. A change to `build.go` alone does **not** move the hash — touch a file under `app/` in the same commit or installed apps never rebuild.
- User-facing text says **"mac app"**, never "menu bar app".
- The app **never calls `NSApp.activate`** after Task 8.
- `internal/webui` tests need `-timeout 40m`.
- Commits use `--signoff`. Never `git add -A` or `git add .`; name files.
- Notifications only work from a bundle installed in `~/Applications` by `worktree setup`, never from a `make macapp` build in `bin/`.

## Review Focus

Five failure modes the spec implies that no task's own happy-path tests would exercise. Each gets a test in the task that owns the code.

1. **`openFullUi` handed an absolute external URL** (a PR/Jira/Slack link) must reach the browser, never become a steer into a window — otherwise the spec's "external links open inside a window" anti-goal happens through the front door. → Task 3.
2. **A declined steer must be dropped, not deferred.** If the user says "stay here" at the unsaved-changes prompt, applying the steer later, out of context, is its own surprise. → Task 5.
3. **A notification bridge reply that rejects or never resolves must still ack `shown: false`.** Otherwise the server waits on a window that will never show it and the notification is silently lost — the spec's explicit anti-goal. → Task 7.
4. **Repeated `?settings` steers must reopen the modal each time.** The provider strips the param after opening, so a naive location-reactive rewrite opens it once and then no-ops — exactly the silent no-op the spec is fixing. → Task 6.
5. **An interrupted migration leaving both `Worktree Menu Bar.app` and `Worktree.app` present** must converge on the new one without stranding either, since a stranded old bundle keeps running with the old behaviour. → Task 2.

---

### Task 1: Rename "menu bar app" to "mac app" in user-facing text and docs

**Files:**
- Modify: `internal/setup/macapp.go` (`macAppKeepPrompt`, the install prompt, restart/still-running lines, uninstall preview lines)
- Modify: `internal/setup/setup.go:162-168` (plan preview lines, no-swiftc hint), `:418`
- Modify: `cmd/setup.go:29` (flag help), `:143`, `:147`
- Modify: `cmd/unread.go:23` (comment)
- Modify: `README.md` (the two headings, setup-step link text, feature paragraph, `make macapp` comment, architecture paragraph)
- Modify: `.claude/CLAUDE.md` (the `macapp` bullet, `make macapp` comment)
- Modify: frontend comments only — `ui/src/MiniApp.tsx`, `ui/src/lib/miniMode.ts`, `ui/src/lib/macBridge.ts`, `ui/src/lib/backgroundStreams.ts`, `ui/src/hooks/useSSE.ts`, `ui/src/pages/MiniPage.tsx`, `ui/src/components/HeaderActions.tsx`, `ui/src/components/settings/SettingsContext.tsx`, `ui/src/components/tasks/modal/TaskDetailModal.tsx`, `ui/src/components/search/SearchSuggestions.tsx`
- Test: `internal/setup/macapp_rename_test.go`

**Interfaces:**
- Consumes: nothing.
- Produces: `macAppKeepPrompt` = `"The worktree mac app is installed. Keep it?"`; install prompt = `"Install the worktree mac app?"`.

- [ ] **Step 1: Write the failing test**

```go
func TestMacAppPromptsSayMacApp(t *testing.T) {
	for _, s := range []string{macAppKeepPrompt, macAppInstallPrompt} {
		if strings.Contains(s, "menu bar") {
			t.Errorf("prompt still says %q: %s", "menu bar", s)
		}
		if !strings.Contains(s, "mac app") {
			t.Errorf("prompt does not say %q: %s", "mac app", s)
		}
	}
}
```

- [ ] **Step 2: Run it and watch it fail**

Run: `go test ./internal/setup/ -run TestMacAppPromptsSayMacApp -v`
Expected: FAIL — `macAppInstallPrompt` undefined (the install prompt is an inline literal today).

- [ ] **Step 3: Extract `macAppInstallPrompt` beside `macAppKeepPrompt` and reword both**

Both constants in `internal/setup/macapp.go`. Use the exact strings in Interfaces.

- [ ] **Step 4: Run it and watch it pass**

Run: `go test ./internal/setup/ -run TestMacAppPromptsSayMacApp -v`
Expected: PASS

- [ ] **Step 5: Reword the remaining Go strings, then the docs and frontend comments**

Every location in Files. In `README.md`, "### The macOS menu bar app" → "### The macOS app" and "### In your menu bar (macOS)" → "### As a mac app (macOS)". Leave `macapp` package/identifier names alone — this task changes prose only.

- [ ] **Step 6: Verify nothing user-facing still says it**

Run: `grep -rn "menu bar app" --include=*.go --include=*.md --include=*.ts --include=*.tsx . | grep -v docs/superpowers/`
Expected: no output.

- [ ] **Step 7: Run the suites the edits touch**

Run: `go test ./internal/setup/ ./cmd/ && cd ui && npx vitest run --silent`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add internal/setup/macapp.go internal/setup/setup.go internal/setup/macapp_rename_test.go cmd/setup.go cmd/unread.go README.md .claude/CLAUDE.md ui/src
git commit --signoff -m "docs: call it the mac app, not the menu bar app"
```

---

### Task 2: Rename the bundle, migrate the old one, and pin the ad-hoc signing identifier

**Files:**
- Modify: `internal/macapp/macapp.go` (`AppName`, add `OldAppNames`)
- Modify: `internal/macapp/app/Info.plist.tmpl` (`CFBundleName`, `CFBundleDisplayName`)
- Modify: `internal/macapp/build.go` (`BuildWithURL`: codesign step)
- Modify: `internal/setup/macapp.go` (`macAppState`, `decideMacApp`, `detectMacApp`, `runMacAppStep`, `UninstallMacApp`)
- Test: `internal/macapp/macapp_test.go`, `internal/setup/macapp_test.go`

**Interfaces:**
- Consumes: Task 1's constants.
- Produces: `macapp.AppName = "Worktree.app"`; `macapp.OldAppNames = []string{"Worktree Menu Bar.app"}`; `macapp.DefaultPaths(home).OldApps []string`; `macAppState.OldInstalled bool`.

- [ ] **Step 1: Write the failing tests**

```go
func TestBuildSignsBundleWithBundleID(t *testing.T) {
	// Runner records argv; assert a codesign call with --force, -s, -, -i, BundleID
	// and the bundle path, after the swiftc call.
}

func TestBuildFailsWhenCodesignFails(t *testing.T) {
	// codesign returns an error -> BuildWithURL returns an error mentioning
	// "codesign", and an existing bundle at appPath is left untouched.
}

func TestDecideMacAppTreatsOldBundleAsInstalled(t *testing.T) {
	// OldInstalled: true, Installed: false, HaveSwiftc: true -> MacAppRebuild,
	// so the run quits and reopens the running old app rather than taking the
	// fresh-install path.
}

func TestDecideMacAppPrefersNewBundleWhenBothPresent(t *testing.T) {
	// Review Focus 5: Installed AND OldInstalled both true -> MacAppRebuild
	// (or MacAppKeep when hashes match), never MacAppOfferInstall.
}

func TestUninstallRemovesOldAndNewBundles(t *testing.T) {
	// Both names on disk -> both gone afterwards.
}
```

- [ ] **Step 2: Run them and watch them fail**

Run: `go test ./internal/macapp/ ./internal/setup/ -run 'Codesign|OldBundle|BothPresent|OldAndNew' -v`
Expected: FAIL — `OldAppNames`, `OldInstalled` and the codesign step do not exist.

- [ ] **Step 3: Add the names and the signing step**

`AppName`, `OldAppNames` and `Paths.OldApps` in `internal/macapp/macapp.go`. In `BuildWithURL`, after `swiftc` succeeds and the plist is written, run `codesign --force -s - -i <BundleID> <staging>`; a failure returns an error before `swapIn`, so the old bundle survives.

- [ ] **Step 4: Teach setup about the old bundle**

`OldInstalled` on `macAppState`, set by `detectMacApp` from `Paths.OldApps`; `decideMacApp` treats it as installed. `runMacAppStep`'s rebuild path removes every old bundle **after** `swapIn` and after rewriting an existing LaunchAgent to the new path. `UninstallMacApp` removes new and old names, and the uninstall preview lists each that exists.

- [ ] **Step 5: Touch a file under `app/` so installed apps rebuild**

A comment in `internal/macapp/app/main.swift` noting that `build.go` ad-hoc signs the bundle with the bundle ID. Required: `build.go` alone does not move `SourceHash`.

- [ ] **Step 6: Run the tests and the uninstall coverage test**

Run: `go test ./internal/macapp/ ./internal/setup/ -v`
Expected: PASS, including `TestUninstallCoversEverySetupStep`.

- [ ] **Step 7: Commit**

```bash
git add internal/macapp/macapp.go internal/macapp/build.go internal/macapp/macapp_test.go internal/macapp/app/Info.plist.tmpl internal/macapp/app/main.swift internal/setup/macapp.go internal/setup/macapp_test.go
git commit --signoff -m "feat(macapp): rename the bundle to Worktree.app, migrate the old one, pin the signing identifier"
```

---

### Task 3: `openFullUi` — the full-UI opener, with an origin guard

**Files:**
- Modify: `ui/src/lib/miniMode.ts` (rename `openExternal` → `openFullUi`)
- Modify: `ui/src/components/OpenInFullUiButton.tsx`, `ui/src/hooks/useModifierOpen.tsx`, `ui/src/pages/MiniPage.tsx`
- Test: `ui/src/lib/miniMode.test.ts`

**Interfaces:**
- Produces: `openFullUi(url: string): void` — resolves `url` against `window.location.origin`; under the mac bridge posts `{ type: "open", url: <absolute> }`, otherwise `window.open(abs, "_blank", "noopener")`. A URL **not** on `window.location.origin` always goes to `window.open`, never to the bridge.

- [ ] **Step 1: Write the failing tests**

```ts
it("posts a server-origin path to the mac bridge", () => { /* postMessage called with {type:"open", url: origin + "/worktree/x"} */ })
it("opens a new tab when there is no mac bridge", () => { /* window.open called */ })
// Review Focus 1
it("never posts an external URL to the bridge, even under the mac bridge", () => {
  openFullUi("https://github.com/o/r/pull/1")
  // expect postMessage NOT called, window.open called with that URL
})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/lib/miniMode.test.ts`
Expected: FAIL — `openFullUi` not exported; the external-URL case posts to the bridge.

- [ ] **Step 3: Implement `openFullUi` and update the three call sites**

Keep the `isMiniRoute()` gating at the call sites exactly as it is. `useMiniLocation` calls `openFullUi`.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd ui && npx vitest run src/lib/miniMode.test.ts`
Expected: PASS

- [ ] **Step 5: Run the frontend suite for the renamed symbol**

Run: `cd ui && npx vitest run --silent`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add ui/src/lib/miniMode.ts ui/src/lib/miniMode.test.ts ui/src/components/OpenInFullUiButton.tsx ui/src/hooks/useModifierOpen.tsx ui/src/pages/MiniPage.tsx
git commit --signoff -m "refactor(ui): openExternal becomes openFullUi and refuses external URLs"
```

---

### Task 4: The app→page navigate hook

**Files:**
- Create: `ui/src/hooks/useMacNavigateHook.ts`
- Modify: `ui/src/App.tsx` (mount it inside `<Router hook={useHomeLocation}>`, in `FullApp` only)
- Test: `ui/src/hooks/useMacNavigateHook.test.tsx`

**Interfaces:**
- Produces: `useMacNavigateHook(): void`, which while mounted assigns `window.__worktreeNavigate = (path: string) => boolean` and deletes it on unmount. Returns `true` when it navigated. Task 10 probes `typeof window.__worktreeNavigate === "function"` and calls it. Task 5 adds the guards inside it.
- Declares `__worktreeNavigate?: (path: string) => boolean` on `Window` in `ui/src/lib/macBridge.ts`'s global block.

- [ ] **Step 1: Write the failing tests**

```tsx
it("installs the hook while mounted and removes it on unmount", () => {})
it("navigates through the router, so the home param is kept", () => {
  // mounted inside a Router with useHomeLocation; calling the hook with
  // "/worktree/a" lands on a location carrying home=
})
it("pushes a history entry rather than replacing one", () => {
  // history.length grows -- this is what feeds WKWebView's backForwardList
})
it("is not installed in the mini app", () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/hooks/useMacNavigateHook.test.tsx`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement `useMacNavigateHook` and mount it**

Inside the `Router`, so it uses `useLocation()`'s navigate (i.e. `useHomeLocation`, which runs targets through `withHomeParam`). Mount in `FullApp`, never in `MiniApp`.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd ui && npx vitest run src/hooks/useMacNavigateHook.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add ui/src/hooks/useMacNavigateHook.ts ui/src/hooks/useMacNavigateHook.test.tsx ui/src/App.tsx ui/src/lib/macBridge.ts
git commit --signoff -m "feat(ui): expose a navigate hook for the mac app to steer a window"
```

---

### Task 5: A steer never destroys work

**Files:**
- Modify: `ui/src/hooks/useMacNavigateHook.ts`
- Create: `ui/src/components/MacSteerPrompt.tsx`
- Modify: `ui/src/App.tsx` (render the prompt beside the hook)
- Modify: `ui/src/components/CmuxFollower.tsx` (export `PROMPT_ATTR`, or move it and `modalOpen` to a shared module — the implementer's call, but both prompts must be invisible to `modalOpen`)
- Test: `ui/src/hooks/useMacNavigateHook.test.tsx`, `ui/src/components/MacSteerPrompt.test.tsx`

**Interfaces:**
- Consumes: Task 4's `useMacNavigateHook`; `hasUnsavedChanges()` from `ui/src/lib/unsavedChanges.ts`; `modalOpen()` and `PROMPT_ATTR` from `ui/src/components/CmuxFollower.tsx`.
- Produces: the hook returns `false` when it prompted instead of navigating.

- [ ] **Step 1: Write the failing tests**

```tsx
it("navigates straight away when nothing is dirty and no modal is open", () => {})
it("prompts instead of navigating when there are unsaved changes", () => {})
it("prompts instead of navigating when a modal is open", () => {})
it("navigates on 'Go anyway'", () => {})
// Review Focus 2
it("drops the steer when the prompt is declined, and does not apply it later", () => {
  // decline, then let a cmux focus event / re-render happen: location unchanged
})
it("does not turn follow-cmux off when declined", () => {
  // unlike CmuxFollower's own prompt
})
it("its own prompt does not count as an open modal", () => {
  // PROMPT_ATTR, so the two prompts can never see each other
})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/hooks/useMacNavigateHook.test.tsx src/components/MacSteerPrompt.test.tsx`
Expected: FAIL — no prompt exists; the hook navigates unconditionally.

- [ ] **Step 3: Add the guards and the prompt**

Titles `"Unsaved changes"` and `"A modal is open"`, matching `CmuxFollower`'s wording. Buttons: go anyway, stay here. Declining clears the pending steer and touches nothing else. Mark the prompt with `PROMPT_ATTR`.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd ui && npx vitest run src/hooks/useMacNavigateHook.test.tsx src/components/MacSteerPrompt.test.tsx`
Expected: PASS

- [ ] **Step 5: Run the frontend suite, in case `modalOpen` moved**

Run: `cd ui && npx vitest run --silent`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add ui/src/hooks/useMacNavigateHook.ts ui/src/hooks/useMacNavigateHook.test.tsx ui/src/components/MacSteerPrompt.tsx ui/src/components/MacSteerPrompt.test.tsx ui/src/components/CmuxFollower.tsx ui/src/App.tsx
git commit --signoff -m "feat(ui): a steer asks before discarding unsaved edits"
```

---

### Task 6: `SettingsProvider` reacts to location changes

**Files:**
- Modify: `ui/src/components/settings/SettingsContext.tsx:29-39`
- Test: `ui/src/components/settings/SettingsContext.test.tsx`

**Interfaces:**
- Consumes: nothing. Must keep stripping the param after opening, so a reload does not reopen the modal.

- [ ] **Step 1: Write the failing tests**

```tsx
it("opens on a ?settings that arrives after mount", () => {})
it("opens at the named tab, and with no target for an unknown tab", () => {})
// Review Focus 4
it("reopens when ?settings arrives a second time", () => {
  // the param is stripped after the first open; a second steer must still work
})
it("does not reopen on a re-render with no param", () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/components/settings/SettingsContext.test.tsx`
Expected: FAIL — the mount-time effect ignores later arrivals.

- [ ] **Step 3: Make the effect depend on the current location**

Read the search string reactively (the same way `TaskModalProvider` does via `useRawSearch`) and key the effect on it, keeping the `replaceState` that strips the param and the `SETTINGS_TABS` validation.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd ui && npx vitest run src/components/settings/SettingsContext.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/settings/SettingsContext.tsx ui/src/components/settings/SettingsContext.test.tsx
git commit --signoff -m "fix(ui): open Settings from a ?settings link that arrives after mount"
```

---

### Task 7: Notifications through the bridge

**Files:**
- Modify: `ui/src/lib/macBridge.ts` (add the reply channel)
- Modify: `ui/src/lib/browserNotify.ts` (`showBrowserNotification` becomes async)
- Modify: `ui/src/hooks/useSSE.ts:176-177`
- Modify: `ui/src/components/NotifySwitch.tsx` (`permission()` and `ask()`)
- Test: `ui/src/lib/browserNotify.test.ts`, `ui/src/lib/macBridge.test.ts`, `ui/src/components/NotifySwitch.test.tsx`

**Interfaces:**
- Produces: `askMac<T>(m: MacAsk): Promise<T | undefined>` in `macBridge.ts`, backed by a `WKScriptMessageHandlerWithReply` handler named `worktreeAsk`; `undefined` when there is no bridge or the call rejects. Asks: `{ type: "notify", msg: NotificationMsg }` → `boolean`; `{ type: "notifyPermission" }` → `"granted" | "denied" | "default"`; `{ type: "notifyRequest" }` → `boolean`.
- Produces: `showBrowserNotification(msg, onClick): Promise<boolean>`.
- Produces: `window.__worktreeNotificationClicked = (id: string) => void`, installed beside the notification listener, which runs `openNotificationTarget` for the matching message from a short-lived id → message map. Task 11 calls it.

- [ ] **Step 1: Write the failing tests**

```ts
it("shows a Notification in a browser and resolves true", async () => {})
it("resolves false in a browser with permission denied", async () => {})
it("asks the mac app when the bridge is present, and resolves what it replies", async () => {})
// Review Focus 3
it("resolves false when the bridge reply rejects", async () => {
  // so useSSE still acks shown:false and the server tries another tab
})
it("records the message so a later click can open its target", async () => {})
```

```tsx
it("NotifySwitch reports the app's authorization under the mac bridge, not 'unsupported'", async () => {})
it("NotifySwitch's enable asks the app for permission under the mac bridge", async () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd ui && npx vitest run src/lib/browserNotify.test.ts src/lib/macBridge.test.ts src/components/NotifySwitch.test.tsx`
Expected: FAIL — `askMac` does not exist; `showBrowserNotification` is synchronous.

- [ ] **Step 3: Add `askMac` and make the notification path async**

`useSSE`'s listener awaits the promise before `api.tabAck`, keeping the existing "ack either way" behaviour. `NotifySwitch`'s `permission()` returns the app's status under the bridge; `ask()` routes to `notifyRequest`.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd ui && npx vitest run src/lib/browserNotify.test.ts src/lib/macBridge.test.ts src/components/NotifySwitch.test.tsx`
Expected: PASS

- [ ] **Step 5: Run the frontend suite**

Run: `cd ui && npx vitest run --silent`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add ui/src/lib/macBridge.ts ui/src/lib/macBridge.test.ts ui/src/lib/browserNotify.ts ui/src/lib/browserNotify.test.ts ui/src/hooks/useSSE.ts ui/src/components/NotifySwitch.tsx ui/src/components/NotifySwitch.test.tsx
git commit --signoff -m "feat(ui): route notifications through the mac app when it hosts the page"
```

---

### Task 8: The dropdown's host becomes a nonactivating panel

No automated tests — see Global Constraints.

**Files:**
- Create: `internal/macapp/app/DropdownPanel.swift`
- Modify: `internal/macapp/app/AppDelegate.swift` (replace `popover` with the panel; delete `NSApp.activate`, `popoverShouldClose`, `NSPopoverDelegate`; `DropdownWebView` can go)
- Modify: `internal/macapp/app/ResizeGrip.swift` (the grip drives the panel's frame where it drove `popover.contentSize`)
- Modify: `docs/web-ui-architecture.md` ("Mini view and menu bar app" → the mac app; rewrite the host, Esc and activation paragraphs)

**Interfaces:**
- Produces: `DropdownPanel: NSPanel` with `canBecomeKey` overridden to `true`; `show(relativeTo button: NSStatusBarButton)`, `close()`, `isShown: Bool`, `contentSize: NSSize`.

- [ ] **Step 1: Build the panel**

`styleMask: [.nonactivatingPanel, .borderless]`, `level = .popUpMenu`, `hidesOnDeactivate = false`, `becomesKeyOnlyIfNeeded = false`, `isOpaque = false`, clear `backgroundColor`, `hasShadow = true`. Content is an `NSVisualEffectView` with `material = .popover`, `blendingMode = .behindWindow`, `state = .active`, a 10pt corner radius and `masksToBounds`, holding the existing web view, offline view and grip.

- [ ] **Step 2: Show it without activating**

Position under the status item's screen rect. Open with `orderFront` + `makeKey()` — **no `NSApp.activate`**, which is deleted. Dismiss on click-outside or on resigning key, matching today's `.transient` behaviour.

- [ ] **Step 3: Simplify Esc**

`close` from the page plus the `closeDropdownOnEsc` setting is now the whole mechanism. `popoverShouldClose` and the `DropdownWebView` `cancelOperation:` override exist only to fight `NSPopover` and are removed. Per the house rule, do not leave tests or comments asserting the old guards are gone.

- [ ] **Step 4: Build**

Run: `make macapp`
Expected: exit 0.

- [ ] **Step 5: Verify by hand — spec checklist items 18-26**

Install with `NONINTERACTIVE=1 make install` so the bundle is in `~/Applications`, then check: the dropdown opens without raising a window and without activating the app; `/`, `U`, `R` work with no click first; the task modal's text fields accept keys; it still looks like a popout; click-away closes; Esc behaves and respects its setting; both saved sizes, the grip and the reset still work; offline view appears and recovers; the unread icon still tracks page and CLI.

- [ ] **Step 6: Commit**

```bash
git add internal/macapp/app/DropdownPanel.swift internal/macapp/app/AppDelegate.swift internal/macapp/app/ResizeGrip.swift docs/web-ui-architecture.md
git commit --signoff -m "feat(macapp): host the dropdown in a nonactivating panel so it never raises a window"
```

---

### Task 9: Windows, chrome, app menu and activation policy

No automated tests.

**Files:**
- Create: `internal/macapp/app/FullWindow.swift`, `internal/macapp/app/WindowManager.swift`, `internal/macapp/app/AppMenu.swift`
- Modify: `internal/macapp/app/AppDelegate.swift` (own the manager; "Open full UI" and "New window" menu items; "More settings in web UI" → "Settings")
- Modify: `docs/web-ui-architecture.md` (new **Full window** subsection), `README.md` (document the window; add a `SCREENSHOT TODO` line in the `menubar.png` style)

**Interfaces:**
- Produces: `FullWindow: NSWindowController` with `webView: WKWebView`, `load(_ url: URL)`, `openInBrowser()`, and `navigate(toPath: String) -> Bool` — declared here, with its body (the hook probe) filled in by Task 10.
- Produces: `WindowManager` with `newWindow() -> FullWindow`, `front: FullWindow?`, `steer(toPath: String)`, `windowCount: Int`; keeps windows in most-recently-focused order from window focus notifications.

- [ ] **Step 1: The window and its web view**

Register the `worktree` script message handler on the window's web view too. That makes `hasMacBridge()` true in the full app, which via `ui/src/lib/backgroundStreams.ts` means its streams **never pause while hidden** — intended, so a minimised follow-cmux window keeps following and keeps its unread state current, and the six-connections-per-host limit the pause protects against does not apply to a `WKWebView`. `ui/src/lib/backgroundStreams.test.ts` already pins that behaviour; record the reasoning in the architecture doc, since it is reached indirectly.

Default website data store (**not** non-persistent), so the login cookie is shared with the dropdown. Navigation policy: same-origin allowed; other `http`/`https`/`mailto` to `NSWorkspace` and cancelled; anything else cancelled. `createWebViewWith` opens a server-origin target in a **new app window** and anything external in the browser. Reuse `OfflineView`, and have `ServerWatch.onUp` fan out to the dropdown and every open window.

- [ ] **Step 2: The toolbar**

Back, Forward, Reload, "Open in browser". Enablement from `canGoBack`/`canGoForward`, refreshed by KVO **and** after every steer and navigation delegate callback — the spike did not prove KVO fires for a `pushState` entry.

- [ ] **Step 3: The manager and the activation policy**

First window switches the app to `.regular`; closing the last returns it to `.accessory`. The app does not quit with its last window.

- [ ] **Step 4: The app menu**

Built in code (there is no nib): App (About, Quit), File (New Window ⌘N, Close Window ⌘W), Edit (Undo/Redo/Cut/Copy/Paste/Select All), View (Reload ⌘R, Back ⌘[, Forward ⌘]), Window. Edit items use the standard first-responder selectors with a **nil target** so they route into the web view.

- [ ] **Step 5: Build**

Run: `make macapp`
Expected: exit 0.

- [ ] **Step 6: Verify by hand — spec checklist items 1, 2, 6, 7, 8, 9, 16, 17**

Dockless at launch; "Open full UI" opens one window and the Dock icon appears; a minimised window keeps its stream (unread stays current); New Window gives a second; an external link inside a window opens in the real browser; "Open in browser" opens the current location and leaves the window; no login prompt; closing every window removes the Dock icon with the dropdown still working; ⌘C/V/A, ⌘W, ⌘Q.

- [ ] **Step 7: Commit**

```bash
git add internal/macapp/app/FullWindow.swift internal/macapp/app/WindowManager.swift internal/macapp/app/AppMenu.swift internal/macapp/app/AppDelegate.swift docs/web-ui-architecture.md README.md
git commit --signoff -m "feat(macapp): full windows with back/forward, new window and open in browser"
```

---

### Task 10: Steering

No automated tests.

**Files:**
- Modify: `internal/macapp/app/WindowManager.swift` (`steer`), `internal/macapp/app/AppDelegate.swift` (message routing)
- Modify: `docs/web-ui-architecture.md`

**Interfaces:**
- Consumes: Task 4's `window.__worktreeNavigate`; Task 9's `WindowManager`.

- [ ] **Step 1: Steer the front window**

Pick the MRU head, creating one if none is open. **Feature-detect** the hook — `evaluateJavaScript` a probe for `typeof window.__worktreeNavigate === "function"` — rather than inferring from load state, which is also true of the login page and of an offline window that has neither. With the hook, navigate through it; without it, `webView.load`. Then deminiaturize and `makeKeyAndOrderFront` the target: a steer must land visibly, with no filtering of the MRU list by visibility or Space.

- [ ] **Step 2: Route the `open` message to a steer**

`open` now means "take me to the full UI". The app still checks the origin and sends anything not on the server origin to `NSWorkspace`. The status item's "Open full UI" and "Settings" steer too.

- [ ] **Step 3: Route messages per web view**

Dispatch on `message.webView`. Dropdown only: `view`, `close`, `unread`, `ready`. Any web view: `login` and `unreachable` — both are true statements about the one shared server, and `App.tsx` and `LoginPage.tsx` send them from the full app as well as the dropdown.

- [ ] **Step 4: Build**

Run: `make macapp`
Expected: exit 0.

- [ ] **Step 5: Verify by hand — spec checklist items 3, 4, 5, 10, 11, 12**

"Open in full UI" from a dropdown modal steers the same window with no new window and no reload flash; Cmd+click an event row does the same; Back and Forward cover a steer as well as an in-page click; follow-cmux still works and a steer moves cmux with it (**with Two-way sync on** — with it off a steer stops the window following, which is accepted); a steer onto an unsaved review comment prompts and declining leaves the window put; Settings opens in both a fresh and an already-open window.

- [ ] **Step 6: Commit**

```bash
git add internal/macapp/app/WindowManager.swift internal/macapp/app/AppDelegate.swift docs/web-ui-architecture.md
git commit --signoff -m "feat(macapp): steer the last-focused window instead of opening tabs"
```

---

### Task 11: Native notifications

No automated tests.

**Files:**
- Create: `internal/macapp/app/Notifications.swift`
- Modify: `internal/macapp/app/AppDelegate.swift` (register the `worktreeAsk` reply handler; set the notification delegate)
- Modify: `internal/setup/macapp.go` (`lsregister -f` after install), `internal/macapp/devbuild` (warn that a `bin/` build cannot show notifications)
- Modify: `docs/web-ui-architecture.md` (**Notifications** subsection and both gotchas)

**Interfaces:**
- Consumes: Task 7's `worktreeAsk` asks (`notify`, `notifyPermission`, `notifyRequest`) and `window.__worktreeNotificationClicked`.

- [ ] **Step 1: Deliver**

`UNUserNotificationCenter`, authorization requested **lazily on the first attempt**, not at launch. Carry the notification id in the request's `userInfo`. Reply `false` on denial or failure, so the page acks `shown: false` and the server's existing fallback finds another tab or cmux.

- [ ] **Step 2: Route the click back to the page**

On click, raise the originating window (deminiaturize, `makeKeyAndOrderFront`, activate) and call `window.__worktreeNotificationClicked(id)` on it. The per-param merge logic stays in `openNotificationTarget` and is not reimplemented in Swift.

- [ ] **Step 3: Make sure the installed bundle is registered**

`lsregister -f` on the bundle after install. The identical bundle failed instantly from an unregistered location in the spike, so this is the difference between working and a silent `UNErrorDomain Code=1`.

- [ ] **Step 4: Build**

Run: `make macapp`
Expected: exit 0.

- [ ] **Step 5: Verify by hand — spec checklist items 13, 14, 15**

**Against an app installed by `worktree setup` into `~/Applications`, never a `bin/` build.** A notification arrives in a window, is clicked, and lands on the right worktree with the right resource or task selected without closing an open task modal; with authorization denied the window acks false and the notification still reaches another tab or cmux; the Notifications settings panel in a window reflects the app's authorization rather than "this browser can't show notifications".

- [ ] **Step 6: Commit**

```bash
git add internal/macapp/app/Notifications.swift internal/macapp/app/AppDelegate.swift internal/setup/macapp.go internal/macapp/devbuild docs/web-ui-architecture.md
git commit --signoff -m "feat(macapp): deliver notifications natively so a window is a complete surface"
```

---

### Task 12: Whole-suite run and the full manual checklist

**Files:**
- Modify: whatever the run turns up.

- [ ] **Step 1: Run everything**

Run: `make test && go test -timeout 40m ./internal/webui/`
Expected: PASS

- [ ] **Step 2: Install and walk the spec's Verification list end to end**

Run: `NONINTERACTIVE=1 make install`
Then all 26 items, in order, including the ones earlier tasks already checked — this is the first run with every piece present at once.

- [ ] **Step 3: Confirm the old bundle is gone and the new one is signed**

Run: `ls ~/Applications | grep -i worktree && codesign -dvv ~/Applications/Worktree.app 2>&1 | grep -E "^Identifier"`
Expected: only `Worktree.app`; identifier `me.turley.worktree.menubar`.

- [ ] **Step 4: Commit any fixes**

```bash
git add <files the run turned up>
git commit --signoff -m "fix: <what the checklist found>"
```

---

## Follow-up tasks (added 2026-12-09, after the user began hands-on testing)

Both requested directly. Task 14 **reverses a documented anti-goal** ("A permanent
Dock icon"); the user asked for it knowing the dropdown must still never raise a
window, which is untouched.

### Task 13: The app's own icon, from the favicon

**Files:**
- Modify: `internal/macapp/app/main.swift` (an `--write-iconset <dir>` path that exits before any `NSApplication` work)
- Modify: `internal/macapp/app/StatusIcon.swift` (expose a square app-icon image built from the existing `monogramPath`)
- Modify: `internal/macapp/build.go` (generate the iconset, run `iconutil`, place `Worktree.icns` in `Contents/Resources`)
- Modify: `internal/macapp/app/Info.plist.tmpl` (`CFBundleIconFile`)
- Test: `internal/macapp/macapp_test.go`

**Interfaces:**
- Produces: `StatusIcon.appIcon(size:) -> NSImage` — the favicon tile (`#5b21b6`, 
  `cornerRadius` proportional to size) with the white monogram, drawn from the same
  `monogramPath` that `TestMonogramMatchesFavicon` pins to `ui/public/favicon.svg`.
- Produces: the built executable, invoked as `<exec> --write-iconset <dir>`, writes
  `icon_{16,32,128,256,512}x{,@2x}.png` and exits 0 without creating a status item,
  a window, or activating.

**Why this shape:** there is no SVG rasteriser on the machine (`rsvg-convert`,
`inkscape`, `magick` all absent) and `sips` cannot read SVG. The app already carries
the favicon's exact path data and colour, so the icon is *drawn* from the same source
of truth rather than converted — which also means it cannot drift from the favicon
without failing the existing test.

- [ ] **Step 1: Write the failing test**

```go
func TestBuildWritesAnAppIcon(t *testing.T) {
	// Runner records argv. Assert, in order: swiftc; the built executable with
	// --write-iconset; iconutil -c icns. Then assert the plist contains
	// CFBundleIconFile and that Build fails if iconutil fails.
}
```

- [ ] **Step 2: Run it and watch it fail**

Run: `go test ./internal/macapp/ -run TestBuildWritesAnAppIcon -v`
Expected: FAIL — no iconset step exists.

- [ ] **Step 3: Draw the icon** — `StatusIcon.appIcon(size:)`, reusing `monogramPath` and `faviconPurple`. No new path data.

- [ ] **Step 4: Add the `--write-iconset` entry point** in `main.swift`, handled before `NSApplication.shared` is touched so it never shows UI.

- [ ] **Step 5: Wire the build** — after `swiftc`, run the executable to fill a temp `.iconset`, `iconutil -c icns` into `Contents/Resources/Worktree.icns`, and set `CFBundleIconFile`. A failure here must fail the build rather than silently ship an iconless app, since `SourceHash` would not retry it.

- [ ] **Step 6: Run the tests**

Run: `go test ./internal/macapp/... && make macapp`
Expected: PASS, exit 0, and `bin/Worktree.app/Contents/Resources/Worktree.icns` exists.

- [ ] **Step 7: Commit**

```bash
git add internal/macapp/app/main.swift internal/macapp/app/StatusIcon.swift internal/macapp/build.go internal/macapp/app/Info.plist.tmpl internal/macapp/macapp_test.go
git commit --signoff -m "feat(macapp): give the app an icon drawn from the favicon monogram"
```

---

### Task 14: A window and a Dock icon on manual launch

**Files:**
- Modify: `internal/macapp/launchagent.go` (`--at-login` in `ProgramArguments`)
- Modify: `internal/macapp/app/LoginItem.swift` (the same argument — the two must emit identical bytes)
- Modify: `internal/macapp/app/main.swift`, `internal/macapp/app/AppDelegate.swift`, `internal/macapp/app/WindowManager.swift`
- Test: `internal/macapp/macapp_test.go`

**The behaviour, as the user specified it:**
- Launched **manually** (Finder, Spotlight, `open`): open one window and appear in the Dock.
- Launched **at login** (the LaunchAgent, which now passes `--at-login`): silent and dockless, exactly as today.
- **Clicking the Dock icon with no window open must open one.** For that the Dock icon has to persist, so: once the app has shown a window in this session it stays `.regular` until quit, rather than dropping back to `.accessory` when the last window closes. A login-started instance that has never shown a window stays `.accessory`.
- The dropdown must still **never** raise a window and must still work with the app `.regular` — that is Task 8's whole point and is not being changed.

- [ ] **Step 1: Write the failing tests**

```go
func TestLaunchAgentPassesAtLogin(t *testing.T) {
	// LaunchAgentPlist contains <string>--at-login</string> after the executable.
}
// TestLoginItemSwiftMatchesLaunchAgentPlist already exists and must still pass,
// so LoginItem.swift has to carry the same argument.
```

- [ ] **Step 2: Run them and watch them fail**

Run: `go test ./internal/macapp/ -run 'AtLogin|LoginItemSwift' -v`
Expected: FAIL on the missing argument.

- [ ] **Step 3: Add the argument** to both emitters.

- [ ] **Step 4: Open a window on manual launch** — in `applicationDidFinishLaunching`, when `--at-login` is absent, open one window.

- [ ] **Step 5: Keep the Dock icon once earned, and answer Dock clicks** — `WindowManager` stops returning to `.accessory` after it has gone `.regular`; implement `applicationShouldHandleReopen(_:hasVisibleWindows:)` to open a window when there are none.

- [ ] **Step 6: Run the tests and build**

Run: `go test ./internal/macapp/... ./internal/setup/... && make macapp && swiftc -typecheck internal/macapp/app/*.swift`
Expected: PASS, exit 0, no warnings.

- [ ] **Step 7: Update the spec and docs** — the design's "A permanent Dock icon" anti-goal and its "Launch stays dockless" line are now wrong; record what replaced them and why, and update `docs/web-ui-architecture.md`.

- [ ] **Step 8: Commit**

```bash
git add internal/macapp/launchagent.go internal/macapp/app internal/macapp/macapp_test.go docs/web-ui-architecture.md docs/superpowers/specs/2026-12-04-mac-full-window-design.md
git commit --signoff -m "feat(macapp): open a window and take the Dock on manual launch"
```
