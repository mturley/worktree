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

// Entry point.
//
// `--at-login` is passed only by the LaunchAgent (internal/macapp/launchagent.go's
// AtLoginArg, and LoginItem.swift, which write the same bytes). It is how the
// app tells the two launches apart:
//
//   - at login: a dock-less accessory app, silent — no Dock icon, no app menu
//     and no window, just the status item AppDelegate creates. As before.
//   - by hand (Finder, Spotlight, `open`): a regular app with a Dock icon,
//     which opens one window, because a launch the user asked for that put
//     nothing on screen would look like it had failed.
//
// The policy is chosen here rather than left to the first window so a manual
// launch is in the Dock from the start instead of flicking in once the window
// appears. WindowManager.applyActivationPolicy is idempotent against
// NSApp.activationPolicy(), so it leaves this alone.
//
// Top-level code is not main-actor isolated under Swift 6, but this is the
// main thread, so say so.
let atLogin = CommandLine.arguments.contains("--at-login")
MainActor.assumeIsolated {
    let app = NSApplication.shared
    // app.delegate is weak; run() never returns
    let delegate = AppDelegate(atLogin: atLogin)
    app.delegate = delegate
    app.setActivationPolicy(atLogin ? .accessory : .regular)
    app.run()
}
