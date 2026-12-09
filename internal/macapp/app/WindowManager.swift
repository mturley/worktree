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
/// and the app menu — and closing the last switches back to `.accessory`. The
/// app does **not** quit with its last window: the status item is still its
/// centre.
@MainActor
final class WindowManager {
    /// Most-recently-focused first.
    private var windows: [FullWindow] = []
    private let serverURL: URL
    private let bridge: WKScriptMessageHandler

    /// A window lost the server, so the one ServerWatch should start.
    var onLostServer: (() -> Void)?
    /// A window's page came back; the watch can stop if nothing else is
    /// offline.
    var onServerBack: (() -> Void)?

    /// Where the first window's size and position are remembered. Later
    /// windows cascade from the front one instead.
    private static let autosaveName = "WorktreeFullWindow"

    init(serverURL: URL, bridge: WKScriptMessageHandler) {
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
    /// follow-cmux state alive; `FullWindow.navigate` says whether it could,
    /// and a window that is still booting, logged out or offline falls back to
    /// a plain load and lands on the steered URL once it recovers.
    func steer(toPath path: String) {
        let url = resolve(path)
        guard let window = front else {
            open(url)
            return
        }
        if !window.navigate(toPath: path) {
            window.load(url)
        }
        window.refreshChromeSoon()
        raise(window)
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

    private func raise(_ window: FullWindow) {
        // Opening or steering a window may bring the app forward — unlike
        // opening the dropdown, which never activates the app.
        NSApp.activate(ignoringOtherApps: true)
        window.raise()
    }

    /// The first window remembers its own frame; the rest cascade down from
    /// the front one so a new window never lands exactly on top of it.
    private func place(_ window: FullWindow) {
        guard let w = window.window else { return }
        if let top = front?.window {
            w.cascadeTopLeft(from: NSPoint(x: top.frame.minX, y: top.frame.maxY))
        } else {
            _ = w.setFrameAutosaveName(WindowManager.autosaveName)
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

    private func forget(_ window: FullWindow) {
        windows.removeAll { $0 === window }
        applyActivationPolicy()
        // The window that just went may have been the offline one, so the
        // server watch gets to reconsider.
        onServerBack?()
    }

    /// `.regular` while any window is open, `.accessory` with none. An
    /// LSUIElement app may do this at runtime; it is the supported way to
    /// launch dockless and show a window later.
    private func applyActivationPolicy() {
        let wanted: NSApplication.ActivationPolicy = windows.isEmpty ? .accessory : .regular
        guard NSApp.activationPolicy() != wanted else { return }
        NSApp.setActivationPolicy(wanted)
    }
}
