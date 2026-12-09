import AppKit

// build.go ad-hoc signs the bundle with the bundle ID as its signing
// identifier (macOS keys notification authorization to it).

// The build draws the bundle's icon by running this executable: `--write-iconset
// <dir>` fills an .iconset for iconutil (internal/macapp/build.go's buildIcon)
// and exits. It is handled here, before NSApplication is so much as mentioned,
// and creates no status item, window or panel — `make macapp` runs it on every
// build, and it must never flash anything onto the screen.
if let flag = CommandLine.arguments.firstIndex(of: "--write-iconset") {
    guard flag + 1 < CommandLine.arguments.count else {
        FileHandle.standardError.write(Data("--write-iconset needs a directory\n".utf8))
        exit(2)
    }
    let dir = CommandLine.arguments[flag + 1]
    do {
        try MainActor.assumeIsolated { try StatusIcon.writeIconset(to: dir) }
    } catch {
        FileHandle.standardError.write(Data("writing \(dir): \(error)\n".utf8))
        exit(1)
    }
    exit(0)
}

// Entry point. A dock-less accessory app: no Dock icon and no app menu, just
// the status item AppDelegate creates. Top-level code is not main-actor
// isolated under Swift 6, but this is the main thread, so say so.
MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate() // app.delegate is weak; run() never returns
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    app.run()
}
