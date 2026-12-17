import AppKit

/// The app's main menu, built in code because the app has no nib and so would
/// otherwise have no menu at all: without one a window's text fields answer
/// to neither Cmd+C/V/A nor Cmd+W, and not even Cmd+Q would work.
///
/// It is installed once at launch. The menu bar only shows while the app is
/// `.regular` (see WindowManager), which is to say while a window is open.
///
/// The Edit items carry the **standard first-responder selectors with a nil
/// target**, so AppKit routes them down the responder chain into the web
/// view, which implements them properly. Hand-rolling copy and paste breaks
/// text fields in small ways. `undo:` and `redo:` are spelled as string
/// selectors because they are declared on no Swift-visible class; the rest
/// come from `NSText`, whose declarations they are.
@MainActor
enum AppMenu {
    /// `target` takes the items that act on the app or its front window:
    /// New Window, Reload, Back and Forward.
    static func install(target: AnyObject) {
        NSApp.mainMenu = build(target: target)
    }

    static func build(target: AnyObject) -> NSMenu {
        // CFBundleName ("Worktree"), not the executable's name, which is
        // WorktreeMenuBar.
        let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "Worktree"
        let main = NSMenu()

        // The first menu is the app menu whatever it is titled.
        let app = submenu(main, title: name)
        app.addItem(item("About \(name)", #selector(NSApplication.orderFrontStandardAboutPanel(_:))))
        app.addItem(.separator())
        app.addItem(item("Quit \(name)", #selector(NSApplication.terminate(_:)), "q"))

        let file = submenu(main, title: "File")
        file.addItem(item("New Window", #selector(AppDelegate.newWindowFromMenu), "n", target: target))
        file.addItem(item("Close Window", #selector(NSWindow.performClose(_:)), "w"))

        let edit = submenu(main, title: "Edit")
        edit.addItem(item("Undo", Selector(("undo:")), "z"))
        edit.addItem(item("Redo", Selector(("redo:")), "z", modifiers: [.command, .shift]))
        edit.addItem(.separator())
        edit.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
        edit.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
        edit.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
        edit.addItem(.separator())
        edit.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))

        let view = submenu(main, title: "View")
        view.addItem(item("Reload", #selector(AppDelegate.reloadFrontWindow), "r", target: target))
        view.addItem(.separator())
        view.addItem(item("Back", #selector(AppDelegate.goBackFrontWindow), "[", target: target))
        view.addItem(item("Forward", #selector(AppDelegate.goForwardFrontWindow), "]", target: target))
        view.addItem(.separator())
        // The web views take these keys themselves (ZoomingWebView), which is
        // what makes the plain Cmd+= spelling work as well as the ⌘+ shown
        // here; the items are the discoverable half and the one that works
        // with no page focused.
        view.addItem(item("Zoom In", #selector(AppDelegate.zoomInFromMenu), "+", target: target))
        view.addItem(item("Zoom Out", #selector(AppDelegate.zoomOutFromMenu), "-", target: target))
        view.addItem(item("Actual Size", #selector(AppDelegate.actualSizeFromMenu), "0", target: target))

        let window = submenu(main, title: "Window")
        window.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
        window.addItem(item("Zoom", #selector(NSWindow.performZoom(_:))))
        window.addItem(.separator())
        window.addItem(item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))))
        // So AppKit keeps the open windows listed beneath those.
        NSApp.windowsMenu = window

        return main
    }

    /// A submenu of `main`. A menu bar's own items hold nothing but their
    /// submenu, hence the pair.
    private static func submenu(_ main: NSMenu, title: String) -> NSMenu {
        let holder = NSMenuItem()
        let menu = NSMenu(title: title)
        holder.submenu = menu
        main.addItem(holder)
        return menu
    }

    /// An item with `target` — nil for the first-responder and NSApp
    /// selectors, which AppKit routes itself.
    private static func item(_ title: String, _ action: Selector, _ key: String = "",
                             modifiers: NSEvent.ModifierFlags = [.command],
                             target: AnyObject? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        if !key.isEmpty { item.keyEquivalentModifierMask = modifiers }
        item.target = target
        return item
    }
}
