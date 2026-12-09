import AppKit
import WebKit

/// The app's full windows, in most-recently-focused order, and the activation
/// policy that follows from there being any.
///
/// MRU order comes from window focus notifications
/// (`NSWindow.didBecomeKeyNotification`), not from creation order: the front
/// window is the one Mike last used, which is the window a steer belongs in.
///
/// The first window switches the app to `.regular` — Dock icon, app switcher
/// and the app menu — and it stays `.regular` for the rest of the session,
/// even with every window closed. That is deliberate: the Dock icon is what
/// the user clicks to get a window back
/// (`applicationShouldHandleReopen`), and an icon that vanished with the last
/// window would leave nothing to click. A login-started instance that has
/// never shown a window is never `.regular` and so stays dockless. The app
/// does **not** quit with its last window: the status item is still its
/// centre.
@MainActor
final class WindowManager {
    /// Most-recently-focused first.
    private var windows: [FullWindow] = []
    private let serverURL: URL
    private let bridge: PageBridge

    /// A window lost the server, so the one ServerWatch should start.
    var onLostServer: (() -> Void)?
    /// A window's page came back; the watch can stop if nothing else is
    /// offline.
    var onServerBack: (() -> Void)?

    /// Where the first window's size and position are remembered. Later
    /// windows cascade from the front one instead.
    private static let autosaveName = "WorktreeFullWindow"

    /// Whether a window has existed in this session, which is what makes the
    /// app `.regular`. One-way: closing the last window does not clear it, so
    /// the Dock icon survives to be clicked. Only quitting resets it, since it
    /// is per-process state.
    private var hasShownWindow = false

    /// Windows that have closed but are not yet released: AppKit is still
    /// inside their close when the manager lets them go (see forget).
    private var closing: [FullWindow] = []

    init(serverURL: URL, bridge: PageBridge) {
        self.serverURL = serverURL
        self.bridge = bridge
        NotificationCenter.default.addObserver(
            self, selector: #selector(windowBecameKey),
            name: NSWindow.didBecomeKeyNotification, object: nil)
    }

    var windowCount: Int { windows.count }

    /// The steer target: the window focused most recently, nil with none open.
    var front: FullWindow? { windows.first }

    /// Whether any window is showing its offline view, which keeps the
    /// server watch running.
    var anyOffline: Bool { windows.contains { $0.isOffline } }

    /// A new window on the server's home page, raised and focused.
    @discardableResult
    func newWindow() -> FullWindow {
        open(serverURL)
    }

    /// A new window on `url`, raised and focused.
    @discardableResult
    func open(_ url: URL) -> FullWindow {
        let window = FullWindow(serverURL: serverURL, bridge: bridge)
        window.onNewWindow = { [weak self] target in self?.open(target) }
        // weak window as well as weak self: the window holds this closure, so
        // capturing it strongly would keep it alive forever.
        window.onClose = { [weak self, weak window] in
            guard let window else { return }
            self?.forget(window)
        }
        window.onLostServer = { [weak self] in self?.onLostServer?() }
        window.onServerBack = { [weak self] in self?.onServerBack?() }
        place(window)
        // Before the window is shown, so it appears with the app already a
        // regular one rather than flicking into the Dock afterwards.
        windows.insert(window, at: 0)
        applyActivationPolicy()
        window.load(url)
        raise(window)
        return window
    }

    /// Takes the front window to `path` (a server-relative path, which may
    /// carry a query), opening one if none is open, and raises it.
    ///
    /// Navigating the page in place keeps the React app, its stream and its
    /// follow-cmux state alive. `FullWindow.navigate` says what the page did
    /// with it: a window that is still booting, logged out or offline has no
    /// navigate hook and falls back to a plain load, landing on the steered
    /// URL once it recovers, while a page that raised a prompt instead keeps
    /// the window exactly where it was.
    ///
    /// The MRU head is the target whatever it is showing and wherever it is:
    /// the list is never filtered by visibility or Space, and a minimised
    /// window is deminiaturized rather than skipped — it is the window the
    /// user last used, and a steer that appeared to do nothing would be worse
    /// than a Space switch.
    ///
    /// The target is raised **before** the navigate, not after: the page may
    /// answer by putting up its unsaved-changes prompt, and a prompt behind
    /// another app or down in the Dock is no prompt at all. It also lands the
    /// window at once instead of after a round trip into the page.
    func steer(toPath path: String) {
        let url = resolve(path)
        guard let window = front else {
            open(url)
            return
        }
        raise(window)
        window.navigate(toPath: path) { [weak window] result in
            guard let window else { return } // closed while the page answered
            switch result {
            case .navigated:
                // A same-document navigation fires no navigation callback, so
                // back/forward enablement is refreshed by hand.
                window.refreshChromeSoon()
            case .prompted, .failed:
                // (`failed`: the hook threw or answered something unknown;
                // the page may hold unsaved work, so it is left alone.)
                // The page is asking, and declining must leave the window
                // exactly where it is: the steer is dropped, not queued and
                // not turned into a load, which would destroy the work the
                // prompt exists to protect.
                break
            case .noHook:
                window.load(url)
            }
        }
    }

    /// The server came back: every offline window reloads where it was.
    func serverCameUp() {
        for window in windows { window.serverCameUp() }
    }

    /// A path, possibly with a query ("/?settings"), against the server
    /// origin. An unparseable one falls back to the home page rather than
    /// leaving the window somewhere else entirely.
    private func resolve(_ path: String) -> URL {
        URL(string: path, relativeTo: serverURL)?.absoluteURL ?? serverURL
    }

    /// The window hosting `view`, if `view` is one of this app's windows'
    /// web views. Read-only: it is how AppDelegate finds the window a page
    /// asked a notification from, since the manager is the only thing that
    /// knows which windows exist.
    func window(for view: WKWebView?) -> FullWindow? {
        guard let view else { return nil }
        return windows.first { $0.webView === view }
    }

    /// Internal, not private: a click on a notification is raised the same
    /// way a steer is — see "Raising a window may activate the app".
    func raise(_ window: FullWindow) {
        // Opening or steering a window may bring the app forward — unlike
        // opening the dropdown, which never activates the app.
        NSApp.activate(ignoringOtherApps: true)
        window.raise()
    }

    /// The first window remembers its own frame; the rest cascade down from
    /// the front one so a new window never lands exactly on top of it.
    private func place(_ window: FullWindow) {
        guard let w = window.window else { return }
        // Every window is placed here, so the controller must not also shift
        // it on showWindow(nil).
        window.shouldCascadeWindows = false
        if let top = front?.window {
            w.cascadeTopLeft(from: NSPoint(x: top.frame.minX, y: top.frame.maxY))
        } else {
            // NSWindow.setFrameAutosaveName only *saves* the frame under the
            // name; restoring it is setFrameUsingName, which is what was
            // missing. Restore first and name the window second, so that if
            // naming it writes the current frame it writes the restored one.
            // The name also goes on the controller, not the window: that is
            // what makes NSWindowController stop cascading on top of the
            // placement done here.
            _ = w.setFrameUsingName(WindowManager.autosaveName)
            window.windowFrameAutosaveName = WindowManager.autosaveName
        }
    }

    @objc private func windowBecameKey(_ notification: Notification) {
        guard let window = notification.object as? NSWindow,
              let full = windows.first(where: { $0.window === window }) else { return }
        moveToFront(full)
    }

    private func moveToFront(_ window: FullWindow) {
        guard let index = windows.firstIndex(where: { $0 === window }), index != 0 else { return }
        windows.remove(at: index)
        windows.insert(window, at: 0)
    }

    /// Called from `windowWillClose`, so the window leaves the MRU list at
    /// once — it must never be handed out as `front` and steered back on
    /// screen after it has gone — while the controller itself is held to the
    /// end of this turn, because AppKit is still inside the window's close
    /// and releasing it there is asking for trouble.
    private func forget(_ window: FullWindow) {
        windows.removeAll { $0 === window }
        closing.append(window)
        Task { @MainActor [weak self] in
            self?.closing.removeAll { $0 === window }
        }
        applyActivationPolicy()
        // The window that just went may have been the offline one, so the
        // server watch gets to reconsider.
        onServerBack?()
    }

    /// `.regular` from the first window onwards, `.accessory` until then. An
    /// LSUIElement app may do this at runtime; it is the supported way to
    /// launch dockless and show a window later.
    ///
    /// Idempotent against `NSApp.activationPolicy()`, so a manual launch that
    /// started `.regular` (main.swift) is left exactly as it is — including
    /// before its first window, which is why this never *lowers* the policy.
    private func applyActivationPolicy() {
        if !windows.isEmpty { hasShownWindow = true }
        let wanted: NSApplication.ActivationPolicy = hasShownWindow ? .regular : .accessory
        guard NSApp.activationPolicy() != wanted else { return }
        NSApp.setActivationPolicy(wanted)
    }
}
