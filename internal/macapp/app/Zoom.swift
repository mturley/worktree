import AppKit
import WebKit

/// The app's page zoom: one level for every surface, persisted across
/// launches, driven by Cmd+Plus / Cmd+Minus / Cmd+0 as in a browser.
///
/// There is deliberately **one** level rather than one per window. Every
/// surface shows the same origin — a browser's per-site zoom would therefore
/// be a single setting anyway — and a level that differed between the
/// dropdown and each window would be a thing to re-set over and over, since
/// windows come and go while the status item stays.
///
/// Setting the level posts `changed`, which every `ZoomingWebView` listens
/// for, so the dropdown and all open windows move together and a window
/// opened later starts at the same level.
@MainActor
enum PageZoom {
    /// The stops the keys step through, in order, the way a browser's zoom
    /// steps rather than scaling by a fixed factor. 1.0 must be among them so
    /// stepping can land back on exactly actual size.
    static let levels: [Double] = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0]

    static let changed = Notification.Name("WorktreePageZoomChanged")

    private static let key = "pageZoom"

    /// The level in force. Reading it falls back to actual size, including
    /// for a stored value that is no longer a sane one — a zoom nothing can
    /// read is worse than no zoom at all.
    private(set) static var current: Double = {
        let saved = UserDefaults.standard.double(forKey: key)
        guard let first = levels.first, let last = levels.last, saved >= first, saved <= last else {
            return 1
        }
        return saved
    }()

    static func zoomIn() { set(step(from: current, by: 1)) }

    static func zoomOut() { set(step(from: current, by: -1)) }

    static func reset() { set(1) }

    /// The next stop above or below `level`, or `level` itself at the end of
    /// the scale. A level between two stops (an older build's, say) steps to
    /// the stop beyond it in that direction rather than snapping backwards.
    static func step(from level: Double, by direction: Int) -> Double {
        if direction > 0 {
            return levels.first { $0 > level + 0.001 } ?? level
        }
        return levels.last { $0 < level - 0.001 } ?? level
    }

    private static func set(_ level: Double) {
        guard level != current else { return }
        current = level
        UserDefaults.standard.set(level, forKey: key)
        NotificationCenter.default.post(name: changed, object: nil)
    }

    /// Whether `event` is one of the zoom shortcuts, and if so performs it.
    ///
    /// Shift is ignored rather than required or refused: Cmd+Plus on most
    /// layouts *is* Cmd+Shift+Equals, and a user who holds shift for the plus
    /// means the same thing as one who doesn't. Both spellings of each key
    /// are matched for the same reason — "=" and "+" arrive from the same
    /// physical key, as do "-" and "_", and the numeric keypad sends the
    /// unshifted ones.
    static func handle(_ event: NSEvent) -> Bool {
        guard event.type == .keyDown else { return false }
        let modifiers = event.modifierFlags
            .intersection(.deviceIndependentFlagsMask)
            .subtracting(.shift)
        guard modifiers == .command else { return false }
        switch event.charactersIgnoringModifiers {
        case "+", "=":
            zoomIn()
        case "-", "_":
            zoomOut()
        case "0":
            reset()
        default:
            return false
        }
        return true
    }
}

/// The web view every surface uses: a `WKWebView` that starts at the current
/// zoom, follows later changes, and takes the zoom shortcuts itself.
///
/// It handles the keys rather than leaving them all to the View menu because
/// a hidden menu item takes part in no command-key matching (Apple's own
/// documentation for `NSMenuItem.isHidden`), so the plain Cmd+Equals spelling
/// could not be covered by a second, hidden item beside the ⌘+ one. The View
/// menu still carries the items: they show the shortcuts and work with the
/// dropdown's web view not first responder. Only one of the two paths ever
/// sees a given event, so a keypress can never zoom twice.
@MainActor
final class ZoomingWebView: WKWebView {
    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        pageZoom = PageZoom.current
        NotificationCenter.default.addObserver(
            self, selector: #selector(zoomChanged), name: PageZoom.changed, object: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used: the app has no nib")
    }

    @objc private func zoomChanged() {
        pageZoom = PageZoom.current
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if PageZoom.handle(event) { return true }
        return super.performKeyEquivalent(with: event)
    }
}
