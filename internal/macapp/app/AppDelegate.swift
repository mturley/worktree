import AppKit
import WebKit

/// The app side of both page channels: the one-way `worktree` handler and the
/// `worktreeAsk` reply handler. AppDelegate is both, and every surface — the
/// dropdown and each window — registers it under both names.
typealias PageBridge = WKScriptMessageHandler & WKScriptMessageHandlerWithReply

/// The status item, the dropdown panel and the web view inside it, plus the
/// full windows (WindowManager) and the app menu (AppMenu).
///
/// The web view loads the web UI's /mini page once at launch and stays alive
/// while the dropdown is closed, so the page's event stream keeps running and
/// the icon stays current. The page talks back through the `worktree` script
/// message handler (ui/src/lib/macBridge.ts).
///
/// That page is the icon's fast path, not its guarantee: WebKit throttles a
/// web view it cannot see and may suspend its process, so anything the app
/// waits on the closed dropdown's page to do by itself can simply never
/// happen. Hence the two backstops the app runs for itself — UnreadWatch for
/// the unread state, and ServerWatch for reachability whenever a page claims
/// the server is gone.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation,
    WKScriptMessageHandler, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate
{
    private var statusItem: NSStatusItem!
    private var icon: StatusIcon!
    private var panel: DropdownPanel!
    private var webView: WKWebView!
    private let offlineView = OfflineView(frame: .zero)
    /// The last unread report, from the page or the CLI (whichever spoke
    /// last), nil until one has. Survives reloads, so `ready` can restore it
    /// rather than guess.
    private var lastUnread: Bool?
    private let unreadWatch = UnreadWatch()
    /// The mode the page last said it shows, whose size the dropdown has.
    private var currentView = DropdownView.collapsed
    /// Whether the page last said a task is open, which widens the dropdown
    /// to at least taskMinWidth until it closes.
    private var taskOpen = false
    /// The last /mini URL that loaded (with its ?task= and such), so coming
    /// back from offline returns to it rather than to plain /mini.
    private var lastMiniURL: URL?
    /// Whether the dropdown's page said `unreachable` and hasn't taken it
    /// back. Set and cleared only for that web view: it is what
    /// `serverCameUp` reloads for, and what keeps the watch running until it
    /// does.
    private var pageUnreachable = false
    /// Fires once, `unreachableGrace` after that message, and starts the
    /// watch if the page still hasn't taken it back.
    private var unreachableTimer: Timer?

    /// How long the dropdown's page gets to reload itself after saying
    /// `unreachable` before the app goes looking for the server on its own.
    /// Comfortably past the page's own RELOAD_AFTER_SECONDS (6, in
    /// `App.tsx`), so a page that is merely wrong reloads on its own
    /// schedule and the app never shortens its retries into a tighter loop.
    /// Only a page that has stopped running JS at all — which is what a
    /// WebKit-suspended web view in a closed panel is — gets this far.
    private static let unreachableGrace: TimeInterval = 10
    private lazy var serverWatch = ServerWatch(url: serverURL)
    private let notifications = Notifications()

    /// The app's full windows. Non-optional and built on first use, so no
    /// AppKit callback can reach it before it exists.
    private lazy var windows: WindowManager = {
        let manager = WindowManager(serverURL: serverURL, bridge: self)
        manager.onLostServer = { [weak self] in self?.serverWatch.start() }
        manager.onServerBack = { [weak self] in self?.stopWatchIfEverythingIsBack() }
        return manager
    }()

    private static let closeOnEscKey = "closeDropdownOnEsc"

    /// "Close dropdown on Esc": whether an Esc with nothing left for the page
    /// to do closes the dropdown. Off, only a click away or the icon does.
    private var closeOnEsc: Bool = UserDefaults.standard.object(forKey: AppDelegate.closeOnEscKey) as? Bool ?? true {
        didSet { UserDefaults.standard.set(closeOnEsc, forKey: AppDelegate.closeOnEscKey) }
    }

    private static let raiseOnCmuxSyncKey = "raiseOnCmuxSync"

    /// "Raise window on cmux sync": whether a window that a cmux workspace
    /// switch has just steered comes to the front (without taking focus —
    /// see `FullWindow.surface`).
    ///
    /// On unless turned off. A synced window exists to sit beside the
    /// terminal, so one that steered itself silently under three other
    /// windows had done half its job; and it is one click here to stop.
    private var raiseOnCmuxSync: Bool =
        UserDefaults.standard.object(forKey: AppDelegate.raiseOnCmuxSyncKey) as? Bool ?? true {
        didSet { UserDefaults.standard.set(raiseOnCmuxSync, forKey: AppDelegate.raiseOnCmuxSyncKey) }
    }

    /// WorktreeServerURL from Info.plist, written at build time.
    private let serverURL: URL = {
        let s = Bundle.main.object(forInfoDictionaryKey: "WorktreeServerURL") as? String
        return URL(string: s ?? "") ?? URL(string: "http://127.0.0.1:8475")!
    }()

    private var miniURL: URL { serverURL.appendingPathComponent("mini") }

    /// Whether the LaunchAgent started this instance (`--at-login`, parsed in
    /// main.swift). A login start is silent and dockless; a manual one opens a
    /// window. Nothing else reads it: it is only the launch decision.
    private let atLogin: Bool

    init(atLogin: Bool) {
        self.atLogin = atLogin
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Before anything else: a click on a notification that *launched* the
        // app is delivered as soon as launching finishes, and would find no
        // delegate if this came later.
        notifications.onClick = { [weak self] id, view in self?.notificationClicked(id, from: view) }
        notifications.start()

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        guard let button = statusItem.button else { return }
        icon = StatusIcon(button: button)
        button.target = self
        button.action = #selector(statusItemClicked)
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "worktree")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page,
                                                             name: "worktreeAsk")
        webView = ZoomingWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self

        DropdownSize.dropRetiredKeys()
        let size = DropdownSize.saved(currentView)
        for view in [webView!, offlineView] as [NSView] {
            view.frame = NSRect(origin: .zero, size: size)
            view.autoresizingMask = [.width, .height]
        }
        offlineView.isHidden = true
        // One watch for every surface: the dropdown and each window reload
        // when the server answers again.
        serverWatch.onUp = { [weak self] in self?.serverCameUp() }

        // Built now rather than with the first window: the menu bar only
        // shows while the app is .regular anyway, which is while a window is
        // open.
        AppMenu.install(target: self)
        unreadWatch.onResult = { [weak self] unread, _ in self?.cliUnread(unread) }
        unreadWatch.start()

        let grip = ResizeGrip(frame: NSRect(x: size.width - ResizeGrip.side, y: 0,
                                            width: ResizeGrip.side, height: ResizeGrip.side))
        grip.autoresizingMask = [.minXMargin, .maxYMargin]
        grip.currentView = { [weak self] in self?.currentView ?? .collapsed }
        grip.taskOpen = { [weak self] in self?.taskOpen ?? false }

        // The grip comes last so it sits above the web view and takes its own
        // clicks.
        panel = DropdownPanel(size: size, content: [webView, offlineView, grip])
        panel.onCancel = { [weak self] in self?.escaped() }
        panel.statusWindow = { [weak self] in self?.statusItem.button?.window }
        grip.panel = panel

        loadMini()

        // A manual launch (Finder, Spotlight, `open`) gets a window; a login
        // start gets only the status item, as it always has. Last, so the
        // status item, the menu and the dropdown all exist before a window
        // can call back into them.
        if !atLogin {
            windows.newWindow()
        }
    }

    // MARK: - Status item

    @objc private func statusItemClicked() {
        if NSApp.currentEvent?.type == .rightMouseUp {
            showMenu()
        } else {
            toggleDropdown()
        }
    }

    private func toggleDropdown() {
        // justClosed as well as isShown: this click may already have closed
        // the panel on its own mouse-down, and a click that closes the
        // dropdown must never reopen it.
        if panel.isShown || panel.justClosed {
            panel.close()
            return
        }
        guard let button = statusItem.button else { return }
        // The screen may have changed since: a size shrunk to fit a smaller
        // one comes back here, as only the fit was shrunk, not the saved size.
        applySize()
        panel.show(relativeTo: button)
        // So keys reach the page (U for Unreads only) without a click first.
        panel.makeFirstResponder(webView)
    }

    private func showMenu() {
        let menu = NSMenu()
        menu.addItem(item("Open full UI", #selector(openFullUI)))
        menu.addItem(item("New window", #selector(newWindowFromMenu)))
        menu.addItem(item("Reload", #selector(reloadPage)))
        menu.addItem(item("Reset dropdown to default size", #selector(resetSize)))
        let login = item("Open at login", #selector(toggleLoginItem))
        login.state = LoginItem.isEnabled ? .on : .off
        menu.addItem(login)
        let purple = item("Use purple wt icon", #selector(togglePurpleIcon))
        purple.state = icon.purple ? .on : .off
        menu.addItem(purple)
        let flash = item("Flash icon on unread activity", #selector(toggleFlash))
        flash.state = icon.flash ? .on : .off
        menu.addItem(flash)
        let closeEsc = item("Close dropdown on Esc", #selector(toggleCloseOnEsc))
        closeEsc.state = closeOnEsc ? .on : .off
        menu.addItem(closeEsc)
        let raiseSync = item("Raise window on cmux sync", #selector(toggleRaiseOnCmuxSync))
        raiseSync.state = raiseOnCmuxSync ? .on : .off
        menu.addItem(raiseSync)
        menu.addItem(item("Settings", #selector(openSettings)))
        menu.addItem(.separator())
        menu.addItem(item("Quit", #selector(quit)))

        // Attaching the menu for one click is the supported way to pop a menu
        // from a status item; detaching it again keeps left click for the
        // dropdown.
        statusItem.menu = menu
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    private func item(_ title: String, _ action: Selector) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        return item
    }

    /// The full UI in a window the app owns — the front one if there is one,
    /// which is what keeps a click here from multiplying near-identical
    /// surfaces.
    @objc private func openFullUI() {
        panel.close()
        windows.steer(toPath: "/")
    }

    /// Another window, however many are already open.
    @objc func newWindowFromMenu() {
        panel.close()
        windows.newWindow()
    }

    /// The Settings modal, in the front window or a new one. No longer "in
    /// web UI": it opens in the app.
    @objc private func openSettings() {
        panel.close()
        windows.steer(toPath: "/?settings")
    }

    // MARK: - The front window's menu items

    @objc func reloadFrontWindow() { windows.front?.reload() }

    @objc func goBackFrontWindow() { windows.front?.goBack() }

    @objc func goForwardFrontWindow() { windows.front?.goForward() }

    // MARK: - Zoom

    /// Zoom acts on every surface at once (see PageZoom), so unlike the items
    /// above these need no front window and are never disabled.

    @objc func zoomInFromMenu() { PageZoom.zoomIn() }

    @objc func zoomOutFromMenu() { PageZoom.zoomOut() }

    @objc func actualSizeFromMenu() { PageZoom.reset() }

    /// The View menu acts on the front window, so its items are off with no
    /// window open and back/forward follow its history.
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(reloadFrontWindow):
            return windows.front != nil
        case #selector(goBackFrontWindow):
            return windows.front?.canGoBack ?? false
        case #selector(goForwardFrontWindow):
            return windows.front?.canGoForward ?? false
        default:
            return true
        }
    }

    /// The status item is the app's centre, so the app outlives its windows.
    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { false }

    /// A click on the Dock icon, or an `open` of an already-running app:
    /// raise a window, opening one if none is open. Without this a Dock click
    /// with every window closed would do nothing at all — and the icon is
    /// there precisely because WindowManager keeps the app `.regular` once a
    /// window has existed.
    ///
    /// The decision comes from the manager's MRU list, not from
    /// `hasVisibleWindows`: a
    /// minimised window is not visible but must be deminiaturized rather than
    /// duplicated, and the dropdown panel, which is not a window the user can
    /// mean here, would otherwise count as one.
    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if let front = windows.front {
            windows.raise(front)
        } else {
            windows.newWindow()
        }
        return true
    }

    @objc private func reloadPage() { loadMini() }

    /// Both modes' sizes, unlike double-clicking the grip, which resets the
    /// one showing.
    @objc private func resetSize() {
        DropdownSize.resetAll()
        applySize()
    }

    /// The page's `view`: moves to that mode's size, widened while a task is open.
    private func setView(_ view: DropdownView, taskOpen: Bool) {
        currentView = view
        self.taskOpen = taskOpen
        applySize()
    }

    /// The current mode's saved size, no narrower than taskMinWidth while a
    /// task is open, as far as it fits the screen holding the icon the
    /// dropdown hangs from. Saves nothing: closing the task returns to the
    /// saved width.
    private func applySize() {
        let screen = statusItem.button?.window?.screen ?? NSScreen.main
        panel.contentSize = DropdownSize.clamped(DropdownSize.saved(currentView), for: currentView,
                                                taskOpen: taskOpen, on: screen)
    }

    @objc private func togglePurpleIcon() { icon.purple.toggle() }

    @objc private func toggleFlash() { icon.flash.toggle() }

    @objc private func toggleCloseOnEsc() { closeOnEsc.toggle() }

    @objc private func toggleRaiseOnCmuxSync() { raiseOnCmuxSync.toggle() }

    @objc private func toggleLoginItem() {
        do {
            try LoginItem.setEnabled(!LoginItem.isEnabled)
        } catch {
            let alert = NSAlert(error: error)
            alert.messageText = "Couldn't change Open at login"
            NSApp.activate(ignoringOtherApps: true)
            alert.runModal()
        }
    }

    @objc private func quit() { NSApp.terminate(nil) }

    private func openInBrowser(_ url: URL) {
        NSWorkspace.shared.open(url)
        panel.close()
    }

    /// The `open` bridge message: "take me to the full UI", in a window the
    /// app owns rather than a new browser tab.
    ///
    /// The origin is **still checked**. Every caller today passes a
    /// server-origin path (external PR/Jira/Slack links are plain links and go
    /// to the browser through the navigation policy instead), but this message
    /// is a general-purpose channel and a future caller must not be able to
    /// put a third-party URL inside an app window. Anything not on the server
    /// origin goes to the browser, as a link would; anything the app does not
    /// hand to the system is dropped.
    private func steer(to url: URL) {
        guard isServerOrigin(url) else {
            if opensExternally(url) { openInBrowser(url) }
            return
        }
        panel.close()
        windows.steer(toPath: serverPath(url))
    }

    // MARK: - Loading

    /// Loads /mini, keeping the current /mini URL (such as ?task=…), or the
    /// last one while offline, so Reload and coming back don't lose the
    /// user's place.
    private func loadMini() {
        if let current = webView.url, isMini(current) {
            webView.load(URLRequest(url: current))
        } else {
            webView.load(URLRequest(url: lastMiniURL ?? miniURL))
        }
    }

    /// Whether url is the server's /mini page (any query or fragment). Exactly
    /// the path /mini, as the page's own isMiniRoute accepts.
    private func isMini(_ url: URL) -> Bool {
        isServerOrigin(url) && url.path == "/mini"
    }

    /// Whether url is on the web UI server: scheme, host and port all equal.
    private func isServerOrigin(_ url: URL) -> Bool {
        url.scheme == serverURL.scheme && url.host == serverURL.host && url.port == serverURL.port
    }

    /// url as the server-relative path a steer takes — path, query and
    /// fragment, with nothing of the origin left in it.
    private func serverPath(_ url: URL) -> String {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return "/" }
        parts.scheme = nil
        parts.host = nil
        parts.port = nil
        parts.user = nil
        parts.password = nil
        let path = parts.string ?? ""
        // "?settings" with an empty path, and the empty string itself, must
        // still name the server's home page.
        return path.hasPrefix("/") ? path : "/" + path
    }

    /// The schemes the app hands to the system: everything else is dropped.
    private func opensExternally(_ url: URL) -> Bool {
        url.scheme == "http" || url.scheme == "https" || url.scheme == "mailto"
    }

    private func showOffline() {
        icon.state = .disconnected
        // The page showing any task is gone.
        setView(currentView, taskOpen: false)
        webView.isHidden = true
        offlineView.isHidden = false
        // A failed load leaves the previous page in place, scripts still
        // running: its own retries would keep failing behind this view.
        // Blank it, and watch for the server instead.
        if webView.url.map(isMini) ?? false { lastMiniURL = webView.url }
        webView.stopLoading()
        webView.loadHTMLString("", baseURL: nil)
        serverWatch.start()
    }

    private func hideOffline() {
        offlineView.isHidden = true
        webView.isHidden = false
        stopWatchIfEverythingIsBack()
    }

    /// ServerWatch's one answer, fanned out: the dropdown and every window
    /// showing its offline view reload where they were. Each surface reloads
    /// only if it is the one that was offline — a window losing the server
    /// also starts the watch now, and that must not disturb the dropdown's
    /// web view, which keeps running untouched while windows come and go.
    private func serverCameUp() {
        if !offlineView.isHidden || pageUnreachable { loadMini() }
        pageIsBack()
        // The watch just had an answer out of the server, so "the server
        // can't be reached" is no longer true however the icon came by it —
        // the dropdown's page or a window's. Restore what was last known;
        // with nothing known, resting, which UnreadWatch corrects within its
        // interval. The reload above will say so again for itself.
        if icon.state == .disconnected {
            icon.state = lastUnread == true ? .unread : .resting
        }
        windows.serverCameUp()
    }

    /// The watch stops once no surface is offline. It stops itself after
    /// calling onUp, so this only matters when one surface came back and
    /// another is still down.
    private func stopWatchIfEverythingIsBack() {
        guard offlineView.isHidden, !pageUnreachable, !windows.anyOffline else { return }
        serverWatch.stop()
    }

    /// The dropdown's page is talking to the server again (it reloaded
    /// itself, or the app reloaded it), so there is nothing left to watch
    /// for on its behalf.
    private func pageIsBack() {
        guard pageUnreachable else { return }
        pageUnreachable = false
        unreachableTimer?.invalidate()
        unreachableTimer = nil
        // The page may have come back by itself, after the grace ran out and
        // the watch started. Nothing else would stop it then: the offline
        // view it usually belongs to was never shown.
        stopWatchIfEverythingIsBack()
    }

    /// The dropdown's page says the server is gone. Its own countdown gets
    /// `unreachableGrace` to prove it is still running, and only if it does
    /// not does the app start looking.
    private func pageSaidUnreachable() {
        guard !pageUnreachable else { return }
        pageUnreachable = true
        let t = Timer(timeInterval: AppDelegate.unreachableGrace, target: self,
                      selector: #selector(graceRanOut), userInfo: nil, repeats: false)
        RunLoop.main.add(t, forMode: .common)
        unreachableTimer = t
    }

    @objc private func graceRanOut() {
        unreachableTimer = nil
        guard pageUnreachable else { return }
        serverWatch.start()
    }

    /// UnreadWatch's backstop report. It moves the icon only while the icon
    /// shows the connected states: offline and needs-login keep their look,
    /// because the CLI reads the database and says nothing about the server
    /// or the login. Those two are taken back by whatever settles them —
    /// `serverCameUp` and the next `ready`/`unread` — restoring from
    /// lastUnread, which this keeps current meanwhile.
    private func cliUnread(_ unread: Bool) {
        lastUnread = unread
        if icon.state == .resting || icon.state == .unread {
            icon.state = unread ? .unread : .resting
        }
    }

    /// Esc is the page's to spend: it closes a modal, menu or the search's
    /// suggestions first, then clears the search and filters, and only with
    /// nothing left asks for the dropdown to close (`close`). So Esc never
    /// closes the dropdown by itself while the page shows. The offline view
    /// has nothing of its own to close, so there Esc closes it directly, if
    /// the setting allows.
    private func escaped() {
        guard closeOnEsc, !offlineView.isHidden else { return }
        panel.close()
    }

    // MARK: - Bridge

    /// The page's messages, routed on **which web view** sent them: the full
    /// app shares most of its code with the dropdown's /mini page, so it does
    /// send some of the same things.
    ///
    /// - **The dropdown's own page only** — `view`, `close`, `unread`, `ready`:
    ///   they size the dropdown and move the status icon, and a window must be
    ///   able to do neither, so they are dropped from any other web view.
    /// - **Any web view** — `login` and `unreachable`: true statements about
    ///   the one shared server (the page's `App.tsx` posts `unreachable` and
    ///   `LoginPage.tsx` posts `login`, and the full app renders both), so a
    ///   window noticing the server is down is news the icon should carry.
    /// - **Any web view** — `open`: "take me to the full UI", from either
    ///   surface.
    func userContentController(_ controller: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else {
            return
        }
        // Identity, not kind: every surface registers the same handler name.
        let fromDropdown = message.webView === webView
        switch type {
        case "unread":
            guard fromDropdown, let unread = body["unread"] as? Bool else { return }
            pageIsBack()
            lastUnread = unread
            icon.state = unread ? .unread : .resting
        case "ready":
            guard fromDropdown else { return }
            pageIsBack()
            // Restore what the page last said; with nothing said yet, leave
            // the icon alone until its first unread report arrives.
            if let unread = lastUnread { icon.state = unread ? .unread : .resting }
        case "close":
            guard fromDropdown, closeOnEsc else { return }
            panel.close()
        case "view":
            guard fromDropdown, let name = body["view"] as? String,
                  let view = DropdownView(rawValue: name) else { return }
            setView(view, taskOpen: body["taskOpen"] as? Bool ?? false)
        case "login":
            if fromDropdown { pageIsBack() }
            icon.state = .needsLogin
            // A window on the login page has no follow hook, so its cached
            // report is stale and the toggle would act on a page that cannot
            // answer. Nil for the dropdown's web view, which is a no-op.
            windows.window(for: message.webView)?.setCmuxFollow(available: false, following: false)
        case "open":
            guard let s = body["url"] as? String, let url = URL(string: s) else { return }
            steer(to: url)
        case "cmuxFollow":
            // Per window: following is a window property, and each window is
            // one page. The dropdown never sends this.
            guard let target = windows.window(for: message.webView) else { return }
            target.setCmuxFollow(available: body["available"] as? Bool ?? false,
                                 following: body["following"] as? Bool ?? false)
        case "cmuxSteered":
            // A cmux workspace switch steered this window to another
            // worktree, so bring it out from behind whatever is in front of
            // it — without focus, which stays in the terminal the switch came
            // from. Per window, like cmuxFollow: nil for the dropdown's web
            // view, and for a window closed between the post and here, and
            // then there is nothing to raise.
            guard raiseOnCmuxSync, let target = windows.window(for: message.webView) else { return }
            target.surface()
        case "unreachable":
            // The page shows its own countdown and reloads itself; if that
            // reload fails at the network level, didFailProvisionalNavigation
            // brings up the offline view.
            //
            // But the dropdown's page says this from a web view in a closed
            // panel, and WebKit throttles a page it cannot see and may
            // suspend its process entirely — so that countdown can simply
            // stop, leaving the icon crossed out and the stream dead until
            // somebody opens the dropdown. So the app gives it
            // `unreachableGrace` to reload itself and then watches for the
            // server on its own, reloading the page from this side (which is
            // also what wakes a suspended web view) once the server answers.
            //
            // A window's `unreachable` moves the icon too, but it is not the
            // dropdown's page and has no grace to wait out: its own
            // countdown runs, and a load that fails brings up its offline
            // view, which starts the watch (`onLostServer`).
            if fromDropdown { pageSaidUnreachable() }
            icon.state = .disconnected
        default:
            break
        }
    }

    // MARK: - Ask bridge

    /// The page's **questions**, which need an answer: the `worktreeAsk`
    /// channel, a `WKScriptMessageHandlerWithReply`, so the page's
    /// `askMac()` gets an awaitable result straight back from `postMessage`.
    /// The reply is the bare JSON value; nil resolves `undefined`, which
    /// every caller reads as "the app could not answer".
    ///
    /// Unlike the one-way `worktree` messages these are **not** routed on
    /// which web view sent them. They say nothing about the dropdown or the
    /// status icon — they ask the app to do something on behalf of whichever
    /// page asked — and the asking view is carried through instead, so a
    /// click on a notification comes back to the page that showed it. (The
    /// dropdown's `/mini` is deliberately not a notification candidate: it
    /// has no `useTabPresence`, so the server never offers it one. It still
    /// gets the handler, because the Notifications settings panel must be
    /// able to read the app's authorization wherever it renders.)
    ///
    /// Every path replies exactly once: WebKit requires it, and a page
    /// awaiting an answer that never comes would hang its ack.
    func userContentController(_ controller: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else {
            return replyHandler(nil, nil)
        }
        let view = message.webView
        switch type {
        case "notify":
            guard let raw = body["msg"] as? [String: Any],
                  let msg = Notifications.Message(raw) else { return replyHandler(nil, nil) }
            Task { replyHandler(await notifications.show(msg, from: view), nil) }
        case "notifyPermission":
            Task { replyHandler(await notifications.permission(), nil) }
        case "notifyRequest":
            Task { replyHandler(await notifications.request(), nil) }
        default:
            replyHandler(nil, nil)
        }
    }

    /// A click on a notification the app showed. The app's whole job is to
    /// put the right page in front and hand the id back: the page decides
    /// what the click opens (`openNotificationTarget` merges the URL params
    /// carefully, and reimplementing that here is explicitly not the design).
    ///
    /// `view` is the web view that asked for the notification.
    ///
    /// - A **window's** page: raise that window — out of the Dock if it was
    ///   minimised, and the app forward with it, because a click is as
    ///   explicit an action as a steer — and tell it.
    /// - The **dropdown's** page: nothing to raise. Its router sends any
    ///   target outside `/mini` through `openFullUi`, which posts `open` and
    ///   so steers a window; the steer raises it. (Unreachable today — the
    ///   server never offers the dropdown a notification — but the channel
    ///   is open to it.)
    /// - **Gone, or an id the app has no record of** (shown by an earlier run
    ///   of the app, or aged out of its map): the front window gets it
    ///   instead. That window's own map will not know the id, which the page
    ///   contract makes a harmless no-op, but it is the window Mike last used
    ///   and bringing it forward beats a click that does nothing at all.
    ///   With no window open there is nothing to raise and nobody to tell, and
    ///   the app does **not** open one: it has no idea what the notification
    ///   was about, and a blank home window is not an answer.
    private func notificationClicked(_ id: String, from view: WKWebView?) {
        if view === webView {
            tellAboutClick(id, webView)
            return
        }
        guard let window = windows.window(for: view) ?? windows.front else { return }
        windows.raise(window)
        tellAboutClick(id, window.webView)
    }

    private func tellAboutClick(_ id: String, _ view: WKWebView) {
        view.evaluateJavaScript(Notifications.clickScript(for: id))
    }

    // MARK: - Navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.allow) }
        let mainFrame = action.targetFrame?.isMainFrame ?? true // nil: a new window
        let leaves = (action.navigationType == .linkActivated || mainFrame) && !isMini(url)
        if leaves && opensExternally(url) {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        } else if leaves && url.scheme != "about" {
            decisionHandler(.cancel)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, opensExternally(url) { NSWorkspace.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // Only the page itself ends offline: the blank page showOffline loads
        // finishes too.
        guard let url = webView.url, isMini(url) else { return }
        lastMiniURL = url
        hideOffline()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadMini()
    }

    private func failed(_ error: Error) {
        let e = error as NSError
        // A navigation we cancelled (sent to the browser) or replaced with
        // another load is not the server being down.
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return } // frame load interrupted
        showOffline()
    }
}
