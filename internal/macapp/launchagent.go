package macapp

import (
	"path/filepath"
	"strings"
)

var plistEscaper = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")

// AtLoginArg marks a start by the LaunchAgent, as opposed to a manual launch
// from Finder, Spotlight or `open`. With it the app launches the way it always
// has — silent, dockless, status item only; without it it opens a window and
// takes a Dock icon. Hard-coded again in app/main.swift, which reads it.
const AtLoginArg = "--at-login"

// LaunchAgentPlist is the ~/Library/LaunchAgents plist that starts the app at
// login. Its presence is the only record that the user wants that.
//
// KEEP IN SYNC with LoginItem.swift (app/LoginItem.swift), which writes the
// same bytes when the user ticks "Open at login";
// TestLoginItemSwiftMatchesLaunchAgentPlist compares the two.
func LaunchAgentPlist(appPath string) []byte {
	executable := plistEscaper.Replace(filepath.Join(appPath, "Contents", "MacOS", ExecName))
	return []byte(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>` + BundleID + `</string>
	<key>ProgramArguments</key>
	<array>
		<string>` + executable + `</string>
		<string>` + AtLoginArg + `</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
</dict>
</plist>
`)
}
