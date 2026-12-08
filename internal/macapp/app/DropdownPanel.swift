import AppKit

/// The window the dropdown hangs in: a nonactivating panel, so it takes key
/// input — the search field, the U, R and / hotkeys, every text field in the
/// task modal — while the app itself stays inactive, so nothing else the app
/// owns is brought forward by opening it.
///
/// A borderless window declines key status unless it says otherwise, hence the
/// `canBecomeKey` override: without it nothing in the page can be typed into.
/// `hidesOnDeactivate` must be off for the same reason a panel is needed at
/// all — the app is not the active one while the dropdown shows.
///
/// The panel owns its own placement under the status item, its sizing
/// (`contentSize`), its click-away dismissal, and its popout look: a vibrant
/// backing with rounded corners and a shadow, drawn rather than inherited from
/// a titlebar.
@MainActor
final class DropdownPanel: NSPanel {
    /// Between the menu bar and the panel's top edge: the small gap a popout
    /// hanging from the menu bar leaves, where a popover's arrow would be.
    private static let gap: CGFloat = 4
    /// How close to the edges of the screen the panel may sit.
    private static let margin: CGFloat = 8
    private static let cornerRadius: CGFloat = 10
    /// How long after a close the status item's click still counts as the one
    /// that closed it. Long enough to cover a click's own down-to-up, short
    /// enough that a deliberate reopen is never swallowed.
    private static let justClosedWindow: TimeInterval = 0.25

    /// Esc that nothing else took. The page spends its own Esc and asks to
    /// close over the bridge instead, and WebKit hands back an Esc the page
    /// didn't want as this, so the panel can't just close: AppDelegate decides.
    var onCancel: (() -> Void)?

    /// The current content size, which is the frame's: the panel is borderless.
    /// Setting it re-places the panel under the status item, so it stays
    /// centred on the icon.
    var contentSize: NSSize {
        get { current }
        set {
            current = newValue
            place()
        }
    }

    var isShown: Bool { isVisible }

    /// When the panel last closed, and whether that was just now. The status
    /// item's click is a toggle, and a click can close the panel before the
    /// button's action runs — the monitor below on its mouse-down, or a
    /// `resignKey` the click provoked — which would leave the action looking
    /// at a closed panel and reopening it. So the action asks this as well as
    /// `isShown`, and it answers once: the next click opens the dropdown.
    private(set) var closedAt: Date?

    var justClosed: Bool {
        guard let closedAt, Date().timeIntervalSince(closedAt) < DropdownPanel.justClosedWindow else {
            return false
        }
        self.closedAt = nil
        return true
    }

    /// The status item's own window, whose clicks are the toggle's to handle.
    /// Asked for each time rather than kept: `NSStatusBar` can replace the
    /// window behind a status item, and a stale one would stop exempting the
    /// icon's own clicks.
    var statusWindow: () -> NSWindow? = { nil }

    private var current: NSSize

    /// The status item's rect in screen coordinates and the screen it is on,
    /// from the last `show`: what the panel hangs from, kept so a resize can
    /// re-place it.
    private var anchor: NSRect?
    private var anchorScreen: NSScreen?

    private var localMonitor: Any?
    private var globalMonitor: Any?

    /// `content` is added to the panel's backing view in order, each view
    /// keeping the frame and autoresizing mask it arrives with.
    init(size: NSSize, content: [NSView]) {
        current = size
        super.init(contentRect: NSRect(origin: .zero, size: size),
                   styleMask: [.nonactivatingPanel, .borderless],
                   backing: .buffered, defer: false)
        level = .popUpMenu
        hidesOnDeactivate = false
        becomesKeyOnlyIfNeeded = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        isReleasedWhenClosed = false
        // It hangs from the menu bar, so it belongs on whichever space is in
        // front, a full-screen app's included.
        collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]

        let backing = NSVisualEffectView(frame: NSRect(origin: .zero, size: size))
        backing.material = .popover
        backing.blendingMode = .behindWindow
        backing.state = .active
        backing.autoresizingMask = [.width, .height]
        backing.wantsLayer = true
        backing.layer?.cornerRadius = DropdownPanel.cornerRadius
        // So the web view's own square corners are cut to match.
        backing.layer?.masksToBounds = true
        for view in content { backing.addSubview(view) }
        contentView = backing
    }

    override var canBecomeKey: Bool { true }

    /// Hangs the panel under `button` and gives it key status without
    /// activating the app, which is the whole point of a nonactivating panel.
    func show(relativeTo button: NSStatusBarButton) {
        if let window = button.window {
            anchor = window.convertToScreen(button.convert(button.bounds, to: nil))
            anchorScreen = window.screen
        } else {
            // Better placed on the main screen than where the icon used to be.
            anchor = nil
            anchorScreen = nil
        }
        closedAt = nil
        place()
        orderFront(nil)
        makeKey()
        watchForClicksAway()
    }

    override func close() {
        stopWatching()
        // Only a close that actually took the panel off screen stamps, so
        // closing an already-closed panel can't extend the window and swallow
        // a later click.
        if isVisible { closedAt = Date() }
        super.close()
    }

    /// Clicking another app's window, or Cmd-Tabbing away, dismisses the
    /// dropdown, the way a transient popover's dismissal does. Asynchronously,
    /// so nothing closes in the middle of a key transition, and only if the
    /// panel hasn't been handed key status straight back.
    override func resignKey() {
        super.resignKey()
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isVisible, !self.isKeyWindow else { return }
            self.close()
        }
    }

    override func cancelOperation(_ sender: Any?) {
        onCancel?()
    }

    // MARK: - Placement

    /// Centred on the status item and hanging just below it, as far as the
    /// screen the status item is on allows. The size itself is already clamped
    /// to that screen (`DropdownSize.clamped`), so this only moves the panel.
    private func place() {
        guard let anchor else {
            setFrame(NSRect(origin: frame.origin, size: current), display: isVisible)
            return
        }
        let visible = (anchorScreen ?? NSScreen.main)?.visibleFrame
            ?? NSRect(origin: frame.origin, size: current)
        var origin = NSPoint(x: anchor.midX - current.width / 2,
                             y: anchor.minY - DropdownPanel.gap - current.height)
        origin.x = max(visible.minX + DropdownPanel.margin,
                       min(origin.x, visible.maxX - DropdownPanel.margin - current.width))
        origin.y = max(origin.y, visible.minY + DropdownPanel.margin)
        setFrame(NSRect(origin: origin, size: current), display: isVisible)
    }

    // MARK: - Click away

    private func watchForClicksAway() {
        guard localMonitor == nil, globalMonitor == nil else { return }
        let mask: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        // Another application's windows.
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] _ in
            self?.close()
        }
        // This application's own: its other windows, but never the status
        // item's, whose click belongs to the toggle. Closing on that
        // mouse-down would leave the button's mouse-up action looking at a
        // closed panel; `justClosed` is what makes the toggle right either
        // way, and this keeps the panel from closing a step early at all.
        localMonitor = NSEvent.addLocalMonitorForEvents(matching: mask) { [weak self] event in
            guard let self else { return event }
            if event.window !== self && event.window !== self.statusWindow() { self.close() }
            return event
        }
    }

    private func stopWatching() {
        for monitor in [localMonitor, globalMonitor] {
            if let monitor { NSEvent.removeMonitor(monitor) }
        }
        localMonitor = nil
        globalMonitor = nil
    }
}
