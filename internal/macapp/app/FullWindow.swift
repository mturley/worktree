import AppKit
import WebKit

/// One full-UI window: a `WKWebView` on the server origin under a toolbar of
/// Back, Forward, Reload and Open in browser.
///
/// The web view uses `WKWebViewConfiguration()`'s **default** website data
/// store, which is the one the dropdown uses, so the login cookie is shared
/// and a window never asks to log in again. A non-persistent store would
/// compile and fail only at runtime, with exactly that prompt.
///
/// The `worktree` script message handler is registered here too, so the page's
/// `hasMacBridge()` is true in the full app. One consequence is reached
/// indirectly and is intended: `ui/src/lib/backgroundStreams.ts` then keeps
/// this window's streams open while it is hidden or minimised, so a
/// follow-cmux window keeps following and its unread state stays current. The
/// six-connections-per-host limit that pause protects against is a browser's,
/// not a `WKWebView`'s.
///
/// WindowManager owns these; AppDelegate handles their bridge messages
/// (routing on `message.webView`) and their offline state.
@MainActor
final class FullWindow: NSWindowController, NSWindowDelegate, NSToolbarDelegate,
    WKNavigationDelegate, WKUIDelegate
{
    let webView: WKWebView

    /// A server-origin `target=_blank`: the natural answer is another window,
    /// which only the manager can make.
    var onNewWindow: ((URL) -> Void)?
    /// This window is closing and the manager should let it go.
    var onClose: (() -> Void)?
    /// A load failed at the network level, so somebody must watch for the
    /// server to come back (AppDelegate owns the one ServerWatch).
    var onLostServer: (() -> Void)?
    /// The page loaded again, so the watch can stop if nothing else is
    /// offline.
    var onServerBack: (() -> Void)?

    /// Whether the offline view is up over the web view.
    var isOffline: Bool { !offlineView.isHidden }

    private let serverURL: URL
    private let offlineView = OfflineView(frame: .zero)
    /// The last server-origin URL that loaded, so coming back from offline
    /// returns to where the window was rather than to the home page.
    private var lastURL: URL?
    private var observations: [NSKeyValueObservation] = []
    private var backItem: NSToolbarItem?
    private var forwardItem: NSToolbarItem?
    private var titleItem: NSToolbarItem?
    private var followItem: NSToolbarItem?
    private var followButton: NSButton?

    /// The page's last report. The page owns this state (sessionStorage, which
    /// is per document and so per window); this is a view of it, refreshed on
    /// the page's mount as well as on change, so a reload cannot leave the
    /// toggle asserting a stale value.
    private var cmuxAvailable = false
    private var followingCmux = false

    /// The centred title, standing in for the chrome's hidden window title.
    /// Truncates in the middle: a worktree page's title ends in the part that
    /// distinguishes it, so clipping the tail would lose the useful half.
    private lazy var titleLabel: NSTextField = {
        let label = NSTextField(labelWithString: "Worktree")
        label.font = .systemFont(ofSize: NSFont.systemFontSize, weight: .semibold)
        label.textColor = .labelColor
        label.alignment = .center
        label.lineBreakMode = .byTruncatingMiddle
        label.cell?.truncatesLastVisibleLine = true
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return label
    }()

    private static let defaultSize = NSSize(width: 1200, height: 800)

    /// `bridge` receives the page's messages on both channels, the one-way
    /// `worktree` and the `worktreeAsk` one that replies. It is kept by the
    /// user content controller, so it must outlive the window — AppDelegate
    /// does.
    init(serverURL: URL, bridge: PageBridge) {
        self.serverURL = serverURL

        let config = WKWebViewConfiguration()
        // Deliberately the default (persistent) data store: see the note above.
        config.userContentController.add(bridge, name: "worktree")
        // The reply channel too, which is what lets this window's page show a
        // notification (a WKWebView has no Notification API) and read the
        // app's authorization. Without it `askMac` resolves undefined, the
        // page acks `shown: false`, and every notification goes somewhere
        // else — see Notifications.swift.
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page,
                                                             name: "worktreeAsk")
        webView = ZoomingWebView(frame: .zero, configuration: config)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: FullWindow.defaultSize),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        window.title = "Worktree"
        window.minSize = NSSize(width: 640, height: 420)
        // WindowManager holds the controller; closing a window must not
        // release the window under it.
        window.isReleasedWhenClosed = false
        // Windows stay windows: the system's "prefer tabs" setting would
        // otherwise fold a new one into the front window as a tab.
        window.tabbingMode = .disallowed
        window.center()
        super.init(window: window)

        window.delegate = self
        webView.navigationDelegate = self
        webView.uiDelegate = self

        let content = NSView(frame: NSRect(origin: .zero, size: FullWindow.defaultSize))
        for view in [webView, offlineView] as [NSView] {
            view.frame = content.bounds
            view.autoresizingMask = [.width, .height]
            content.addSubview(view)
        }
        offlineView.isHidden = true
        window.contentView = content

        let toolbar = NSToolbar(identifier: "FullWindowToolbar")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        window.toolbar = toolbar
        // Compact: a shorter bar, with AppKit choosing the glyph size and the
        // bezel to match. Deliberately NO symbol configuration on the item
        // images — setting one makes each image report that exact size, and a
        // bordered item's bezel hugs its image, so the bezel shrank with the
        // glyph and the padding inside it never appeared however small the
        // symbol got. Left alone, the icons come out compact AND spaced.
        window.toolbarStyle = .unifiedCompact

        // The title bar in the favicon's purple, so this window is findable
        // among a screen of others. A transparent titlebar lets the window's
        // own background colour through it; the web view covers the rest, so
        // the colour is only ever the bar.
        //
        // darkAqua with it: the traffic lights, the toolbar glyphs and the
        // title are all drawn for a dark background, which #5b21b6 is. Left
        // on the system appearance they would come out dark-on-dark in light
        // mode. The page itself is dark-only anyway (forceColorScheme).
        window.appearance = NSAppearance(named: .darkAqua)
        window.titlebarAppearsTransparent = true
        window.backgroundColor = StatusIcon.faviconPurple
        // The controls sit at the leading edge, so the title cannot: in
        // .unified style AppKit draws window.title there and pushes the items
        // right of it. Hiding it frees that edge, and titleItem puts the text
        // back in the centre. window.title itself stays set either way — the
        // Window menu reads it, not the chrome (see applyTitle).
        window.titleVisibility = .hidden
        toolbar.centeredItemIdentifier = Item.title

        // KVO on canGoBack/canGoForward. The spike proved pushState entries
        // reach the back-forward list but not that KVO fires for them, so
        // refreshChrome() also runs after every navigation callback.
        for keyPath in [\WKWebView.canGoBack, \WKWebView.canGoForward] as [KeyPath<WKWebView, Bool>] {
            observations.append(webView.observe(keyPath, options: [.new]) { [weak self] _, _ in
                Task { @MainActor in self?.refreshChrome() }
            })
        }
        // And on url, which is KVO-compliant and does change for a
        // same-document navigation — a pushState, a popstate from goBack(), a
        // steer in place — none of which fires a navigation delegate callback
        // at all. This is the deterministic signal for those; the short timer
        // in refreshChromeSoon() is only a backstop behind it.
        observations.append(webView.observe(\.url, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.refreshChrome() }
        })
        // The Window menu lists windows by title, so identical titles would
        // make it useless.
        observations.append(webView.observe(\.title, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.applyTitle() }
        })
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    // MARK: - Loading

    func load(_ url: URL) {
        hideOffline()
        webView.load(URLRequest(url: url))
    }

    /// Reloads the current location, or loads the last one that loaded if the
    /// offline view blanked the web view.
    func reload() {
        if let url = webView.url, isServerOrigin(url) {
            // reload(), not load(): a load would push a back-forward entry,
            // and Back after a reload would then look like it did nothing.
            webView.reload()
        } else {
            load(lastURL ?? serverURL)
        }
    }

    /// Hands the window's current location to the browser, leaving the window
    /// as it is.
    func openInBrowser() {
        let url = webView.url.flatMap { isServerOrigin($0) ? $0 : nil } ?? lastURL ?? serverURL
        NSWorkspace.shared.open(url)
    }

    /// What a steer did to the page.
    enum NavigateResult {
        /// The page navigated in place, or was already at the path.
        case navigated
        /// The page has the hook and raised its own prompt instead (unsaved
        /// edits, or a modal open). The steer is **dropped**, never turned
        /// into a load: a load would destroy exactly the work the prompt is
        /// guarding, and the user is being asked rather than refused.
        case prompted
        /// This page has no hook, so it cannot be steered: it is still
        /// booting, it is the login page, or it is the blank page under the
        /// offline view. The caller loads the URL instead.
        case noHook
        /// The hook exists but threw, or the page's answer was not one we
        /// know. The page may hold unsaved work, so like `prompted` this must
        /// never turn into a load.
        case failed
    }

    /// Navigates the page in place through the hook the full app installs
    /// (`window.__worktreeNavigate`), which is a `pushState` — the React app,
    /// its `/api/stream` connection and its follow-cmux state all stay alive,
    /// and the entry lands in the back-forward list, so the window's Back
    /// covers a steer as well as an ordinary click.
    ///
    /// The hook is **feature-detected**, not inferred from the load state:
    /// "has finished loading the server origin" is also true of the login page
    /// and of a window whose offline view is up over a blanked web view
    /// (`LoginPage` and `ServerUnreachable` sit above `FullApp` in the page's
    /// `App.tsx`), and neither has the hook — a steer aimed at the load state
    /// would be silently swallowed by those.
    ///
    /// The probe and the navigate are **one** `evaluateJavaScript`: two round
    /// trips would leave a gap in which the page could reload out from under
    /// the answer, and there is no decision to take between them. The result is
    /// four-valued precisely so `prompted` cannot be mistaken for "could not
    /// steer" and turned into a load.
    func navigate(toPath path: String, completion: @escaping @MainActor (NavigateResult) -> Void) {
        let script = """
        (function() {
          if (typeof window.__worktreeNavigate !== "function") return "noHook";
          try {
            return window.__worktreeNavigate(\(FullWindow.jsString(path))) ? "navigated" : "prompted";
          } catch (e) {
            return "failed";
          }
        })()
        """
        webView.evaluateJavaScript(script) { value, _ in
            // Loading is destructive and doing nothing is merely inert, so
            // `noHook` is only ever the probe positively saying the hook is
            // absent. An error (no page, no JS context) or an answer we do
            // not recognise is `failed`: no load.
            let result: NavigateResult
            switch value as? String {
            case "navigated": result = .navigated
            case "prompted": result = .prompted
            case "noHook": result = .noHook
            default: result = .failed
            }
            Task { @MainActor in completion(result) }
        }
    }

    /// `s` as a JavaScript string literal, so nothing inside a path can alter
    /// the script around it. See `JS.string`, which the app's other page
    /// scripts quote with too.
    private static func jsString(_ s: String) -> String { JS.string(s) }

    /// Brings the window to the front, out of the Dock if it was minimised.
    /// A steer is an explicit action, so it must land visibly.
    func raise() {
        if window?.isMiniaturized ?? false { window?.deminiaturize(nil) }
        showWindow(nil)
    }

    /// Brings the window above other windows **without** activating the app or
    /// taking key: a cmux switch came from the terminal, and the typing
    /// belongs there. `orderFrontRegardless` is the call that does this while
    /// the app is inactive — `showWindow`/`makeKeyAndOrderFront` would pull
    /// focus over.
    ///
    /// Deliberately a second method rather than a flag on `raise()`: a steer
    /// that should take focus (a notification click, "Open full UI") must not
    /// become one that does not by someone flipping an argument.
    ///
    /// Two cases are left alone on purpose, both for the same reason — the
    /// window waiting where it is beats yanking the user somewhere:
    ///
    /// - **Another Space**: raising without activating cannot switch Spaces,
    ///   so the window stays on its own.
    /// - **Minimised**: it stays in the Dock. `raise()` deminiaturizes, but
    ///   that makes the window key, which is exactly the focus this must not
    ///   take; a window that un-minimised itself and swallowed the next
    ///   keystroke would be worse than one that waits. The page has still
    ///   moved, so it is on the steered worktree when the user comes back
    ///   to it.
    ///
    /// Anything added here must keep that promise: no `showWindow`, no
    /// `makeKey`, no `NSApp.activate`, no `deminiaturize`.
    /// `TestSurfaceNeverTakesFocus` (internal/macapp) fails if one appears.
    func surface() {
        window?.orderFrontRegardless()
    }

    func goBack() {
        webView.goBack()
        refreshChromeSoon()
    }

    func goForward() {
        webView.goForward()
        refreshChromeSoon()
    }

    var canGoBack: Bool { webView.canGoBack }
    var canGoForward: Bool { webView.canGoForward }

    /// The server came back: reload whatever this window was showing.
    func serverCameUp() {
        guard isOffline else { return }
        reload()
    }

    private func applyTitle() {
        let title = webView.title ?? ""
        let shown = title.isEmpty ? "Worktree" : title
        // window.title still carries it even though the chrome hides it: the
        // Window menu lists windows by title.
        window?.title = shown
        titleLabel.stringValue = shown
        titleLabel.toolTip = shown
    }

    // MARK: - Offline

    /// Forgets the page's last report. Called when the page is blanked or
    /// replaced: the cache would otherwise keep the toggle visible and acting
    /// on a page that cannot answer. The page re-reports on mount, so nothing
    /// is lost by dropping it.
    private func forgetCmuxFollow() {
        setCmuxFollow(available: false, following: false)
    }

    private func showOffline() {
        forgetCmuxFollow()
        if let url = webView.url, isServerOrigin(url) { lastURL = url }
        webView.isHidden = true
        offlineView.isHidden = false
        // A failed load leaves the previous page in place with its scripts
        // running: its own retries would keep failing behind this view.
        webView.stopLoading()
        webView.loadHTMLString("", baseURL: nil)
        onLostServer?()
    }

    private func hideOffline() {
        guard isOffline else { return }
        offlineView.isHidden = true
        webView.isHidden = false
        onServerBack?()
    }

    // MARK: - Origin

    /// Whether url is on the web UI server: scheme, host and port all equal.
    private func isServerOrigin(_ url: URL) -> Bool {
        url.scheme == serverURL.scheme && url.host == serverURL.host && url.port == serverURL.port
    }

    /// The schemes the app hands to the system; everything else is dropped.
    private func opensExternally(_ url: URL) -> Bool {
        url.scheme == "http" || url.scheme == "https" || url.scheme == "mailto"
    }

    // MARK: - Toolbar

    private enum Item {
        static let back = NSToolbarItem.Identifier("back")
        static let forward = NSToolbarItem.Identifier("forward")
        static let reload = NSToolbarItem.Identifier("reload")
        static let openInBrowser = NSToolbarItem.Identifier("openInBrowser")
        static let title = NSToolbarItem.Identifier("title")
        static let followCmux = NSToolbarItem.Identifier("followCmux")
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [Item.back, Item.forward, Item.reload, Item.openInBrowser, Item.title, .flexibleSpace, Item.followCmux]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier,
                 willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        switch identifier {
        case Item.back:
            let item = button(identifier, "Back", "chevron.left", #selector(toolbarBack))
            backItem = item
            item.isEnabled = webView.canGoBack
            return item
        case Item.forward:
            let item = button(identifier, "Forward", "chevron.right", #selector(toolbarForward))
            forwardItem = item
            item.isEnabled = webView.canGoForward
            return item
        case Item.reload:
            return button(identifier, "Reload", "arrow.clockwise", #selector(toolbarReload))
        case Item.openInBrowser:
            // A bare arrow, not Safari's compass, which was unreadable small —
            // and not "arrow.up.right.square", which would hand back the same
            // problem in a different shape.
            return button(identifier, "Open in browser", "arrow.up.right",
                          #selector(toolbarOpenInBrowser))
        case Item.followCmux:
            // A push-on/push-off button rather than the plain `button` helper:
            // NSToolbarItem carries no on/off state of its own, so the state
            // has to live on a control, and a latching button shows it without
            // needing a label beside it.
            let item = NSToolbarItem(itemIdentifier: identifier)
            let label = Self.followOffTitle
            let toggle = NSButton(frame: .zero)
            toggle.setButtonType(.pushOnPushOff)
            toggle.bezelStyle = .texturedRounded
            // Two arrows passing each other, as the page's own icon is.
            // "arrow.triangle.2.circlepath" read as a reload button, and
            // there is a real one three items to its left.
            toggle.image = Self.paddedSymbol("arrow.left.arrow.right", label)
            toggle.title = label
            toggle.imagePosition = toggle.image == nil ? .noImage : .imageLeading
            toggle.target = self
            toggle.action = #selector(toolbarToggleFollowCmux)
            // Keeps the glyph and the word at full strength in both states:
            // AppKit dims a borderless button's content, which is the same
            // trap the navigation items fell into (see paddedSymbol).
            toggle.contentTintColor = Self.inkColor
            // Measured bordered, which is the taller of the two states, and
            // kept as the height for both.
            toggle.sizeToFit()
            item.view = toggle
            item.label = label
            item.toolTip = "Switching workspaces in cmux opens the matching worktree in this window"
            followButton = toggle
            followItem = item
            applyFollowCmux()
            return item
        case Item.title:
            let item = NSToolbarItem(itemIdentifier: identifier)
            item.view = titleLabel
            // Never the item dropped when the toolbar runs out of room: a
            // window with no title reads as broken, while a control that
            // overflows into the chevron does not.
            item.visibilityPriority = .high
            titleItem = item
            return item
        default:
            return nil
        }
    }

    /// The ink, and the canvas it is centred in. The canvas is what gives the
    /// glyphs room: a bordered item's bezel hugs its IMAGE, so configuring the
    /// symbol smaller shrank the bezel with it and the glyph went on filling
    /// the box however small both got. Drawing small ink into a larger square
    /// is what separates the two.
    ///
    /// The navigation items are borderless, so for them the canvas is plain
    /// spacing — which is why the ink can be close to the canvas here and
    /// still look right, where inside a bezel the same pair looked tiny.
    private static let inkSize: CGFloat = 15
    private static let canvasSize = NSSize(width: 21, height: 21)

    /// Full strength, and the dimmed version for a button with nowhere to go.
    /// Plain white rather than `labelColor` because this window's appearance
    /// is pinned to darkAqua for the purple bar, and a colour baked into an
    /// image cannot re-resolve itself later anyway.
    private static let inkColor = NSColor.white


    /// A symbol drawn small, centred in a larger transparent square, so the
    /// bezel that hugs it comes out roomy rather than tight.
    ///
    /// NOT a template image: AppKit draws a template in a BORDERLESS toolbar
    /// item at a dimmed tint, with no way to ask for full strength, so the
    /// navigation buttons read as disabled when they were not.
    ///
    /// Full strength in the image, and AppKit's own dimming for the disabled
    /// state on top of it — which is the right division. Baking the dimming
    /// in as well made it dim twice over, until the glyph was dark enough
    /// against the purple to look like a hole; and keeping the item enabled to
    /// stop that left it clickable, with a pressed flash that gave the game
    /// away.
    private static func paddedSymbol(_ name: String, _ label: String) -> NSImage? {
        guard let ink = NSImage(systemSymbolName: name, accessibilityDescription: label)?
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: inkSize, weight: .regular))
        else { return nil }
        let padded = NSImage(size: canvasSize, flipped: false) { rect in
            let size = ink.size
            // Rounded: (canvas - ink) / 2 is fractional whenever the two have
            // different parity, and drawing a symbol at a half-point origin
            // blurs it. The handler is re-run per scale factor, so the glyph
            // itself stays vector-sharp — only the offset had to be fixed.
            ink.draw(at: NSPoint(x: ((rect.width - size.width) / 2).rounded(),
                                 y: ((rect.height - size.height) / 2).rounded()),
                     from: .zero, operation: .sourceOver, fraction: 1)
            // Tint what was just drawn: sourceAtop paints the colour only
            // where the glyph has ink.
            inkColor.set()
            rect.fill(using: .sourceAtop)
            return true
        }
        padded.isTemplate = false
        padded.accessibilityDescription = label
        return padded
    }


    /// A toolbar button that validates nothing of its own: back and forward
    /// are enabled by refreshChrome(), the other two always are.
    private func button(_ identifier: NSToolbarItem.Identifier, _ label: String,
                        _ symbol: String, _ action: Selector) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: identifier)
        item.label = label
        item.toolTip = label
        item.image = Self.paddedSymbol(symbol, label)
        item.target = self
        item.action = action
        item.autovalidates = false
        // Borderless: these are actions, and four bezels in a row was a lot of
        // furniture for a short bar. The sync toggle keeps its bezel — it
        // carries an on/off state, which a latched borderless button shows
        // nothing of.
        item.isBordered = false
        return item
    }

    /// Back and forward enablement, from `canGoBack`/`canGoForward`. Called by
    /// KVO and again after every navigation callback, because the spike did
    /// not prove KVO fires for a pushState entry.
    func refreshChrome() {
        backItem?.isEnabled = webView.canGoBack
        forwardItem?.isEnabled = webView.canGoForward
    }

    /// Now and shortly after, as a backstop for the moves that produce no
    /// navigation callback at all: walking a pushState entry and steering in
    /// place are both same-document navigations. KVO on `url`
    /// is what actually covers those; this only catches a quiet KVO, and
    /// cannot be relied on alone because a move that lands later than the
    /// delay would outrun it. The flags are read from the web view either way,
    /// so a redundant refresh costs nothing.
    func refreshChromeSoon() {
        refreshChrome()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            self?.refreshChrome()
        }
    }

    /// Called by AppDelegate when this window's page reports its state.
    func setCmuxFollow(available: Bool, following: Bool) {
        cmuxAvailable = available
        followingCmux = following
        applyFollowCmux()
    }

    /// Hidden rather than disabled when the server is not running inside cmux:
    /// the page's own toggle hides for the same reason, and a greyed control
    /// invites a hunt for why.
    /// Offering it, and reporting it: a latched button says "on" by looking
    /// pressed, which is easy to miss, so the word carries it too.
    static let followOffTitle = "Sync with cmux"
    static let followOnTitle = "Synced with cmux"

    private func applyFollowCmux() {
        followItem?.isHidden = !cmuxAvailable
        followButton?.state = followingCmux ? .on : .off
        // Bezel only while it is on: off, it is an offer and sits as flat as
        // the navigation buttons beside it; on, the bezel is what says so at
        // a glance, alongside the word.
        followButton?.isBordered = followingCmux
        let title = followingCmux ? Self.followOnTitle : Self.followOffTitle
        // The plain title first, and the measurement from it: sizeToFit reads
        // `title`, not `attributedTitle`, so a button carrying only the
        // attributed one measures as empty — which is how this button
        // vanished altogether.
        followButton?.title = title
        followButton?.sizeToFit()
        // Then the attributed title, for its colour alone: a pushed-on
        // textured button draws a plain title dark against the accent fill —
        // black on blue — and contentTintColor does not reach it. Set after
        // the measurement, so it cannot affect the size.
        followButton?.attributedTitle = NSAttributedString(string: title, attributes: [
            .foregroundColor: Self.inkColor,
            .font: NSFont.systemFont(ofSize: NSFont.systemFontSize),
        ])
        followItem?.label = title

        // The content sits a point or two higher without its bezel, which has
        // internal insets a borderless button does not. Left alone
        // deliberately: pinning the button's frame, pinning its height with a
        // constraint, and centring it in a fixed-height host were all tried,
        // the last of which collapsed the button to nothing. The shift is on
        // one control, only when toggled, and the cure kept being worse.
    }

    @objc private func toolbarToggleFollowCmux() {
        // Optimistically flip nothing: the page is the owner, and its report
        // comes back through setCmuxFollow. Feature-detected because a window
        // on the login or offline screen has no hook at all.
        let on = !followingCmux
        let js = "typeof window.__worktreeSetFollowCmux === 'function'"
            + " ? (window.__worktreeSetFollowCmux(\(on ? "true" : "false")), true) : false"
        webView.evaluateJavaScript(js) { [weak self] value, _ in
            // A push-on/push-off button latches on the click itself, before
            // this runs. A page with no hook (the login screen, the offline
            // view) never reports back, so without this the button would sit
            // latched to a state the page never took.
            guard value as? Bool != true else { return }
            Task { @MainActor in self?.applyFollowCmux() }
        }
    }

    @objc private func toolbarBack() { goBack() }
    @objc private func toolbarForward() { goForward() }
    @objc private func toolbarReload() { reload() }
    @objc private func toolbarOpenInBrowser() { openInBrowser() }

    // MARK: - Window

    func windowWillClose(_ notification: Notification) {
        // Synchronously, so a closing window is never still the manager's
        // `front` and so can never be steered back on screen after it has
        // gone. The manager holds the controller for the rest of this turn
        // rather than deallocating it inside AppKit's own close.
        onClose?()
    }

    // MARK: - Navigation

    /// The inverse of the dropdown's rule, which pins it to /mini: this is the
    /// full app, so it navigates. Other http/https/mailto go to the browser;
    /// anything else is dropped.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.allow) }
        if isServerOrigin(url) || url.scheme == "about" {
            decisionHandler(.allow)
        } else if opensExternally(url) {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        } else {
            decisionHandler(.cancel)
        }
    }

    /// A target=_blank: the full UI in another app window, anything else in
    /// the browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if isServerOrigin(url) {
                onNewWindow?(url)
            } else if opensExternally(url) {
                NSWorkspace.shared.open(url)
            }
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // The blank page showOffline loads finishes too, and is not the page
        // coming back.
        if let url = webView.url, isServerOrigin(url) {
            lastURL = url
            hideOffline()
        }
        applyTitle()
        refreshChrome()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        refreshChrome()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        reload()
    }

    private func failed(_ error: Error) {
        refreshChrome()
        let e = error as NSError
        // A navigation we cancelled (sent to the browser) or replaced with
        // another load is not the server being down.
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return } // frame load interrupted
        showOffline()
    }
}
