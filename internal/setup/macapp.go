package setup

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/mturley/worktree/internal/macapp"
	"github.com/mturley/worktree/internal/ui"
)

// MacAppAction is what the mac app step does this run.
type MacAppAction int

const (
	MacAppNone           MacAppAction = iota // not macOS
	MacAppNoSwiftc                           // macOS, not installed, no developer tools: preview a hint only
	MacAppOfferInstall                       // interactive, not installed
	MacAppSkipUnattended                     // non-interactive, not installed
	MacAppRebuild                            // installed, hash differs: ask to keep, then rebuild
	MacAppKeep                               // installed, nothing to rebuild (or no tools to): ask to keep
)

const macAppKeepPrompt = "The worktree mac app is installed. Keep it?"

// macAppInstallPrompt is the question offering a first install.
const macAppInstallPrompt = "Install the worktree mac app?"

type macAppState struct {
	GOOS string
	// HaveSwiftc means a usable Swift toolchain (see swiftToolchainUsable),
	// not merely a swiftc on PATH.
	HaveSwiftc, NonInteractive bool
	Installed                  bool
	// OldInstalled means a bundle under an old name (macapp.OldAppNames) is
	// on disk; it counts as installed so the run migrates it.
	OldInstalled              bool
	InstalledHash, SourceHash string
}

func decideMacApp(s macAppState) MacAppAction {
	if s.GOOS != "darwin" {
		return MacAppNone
	}
	if s.Installed || s.OldInstalled {
		// An old bundle has no hash under the new name, so it always differs.
		if s.HaveSwiftc && (!s.Installed || s.InstalledHash != s.SourceHash) {
			return MacAppRebuild
		}
		return MacAppKeep
	}
	if !s.HaveSwiftc {
		return MacAppNoSwiftc
	}
	if s.NonInteractive {
		return MacAppSkipUnattended
	}
	return MacAppOfferInstall
}

// detectMacApp gathers the real machine state for decideMacApp.
func detectMacApp() MacAppAction {
	s := macAppState{GOOS: runtime.GOOS, NonInteractive: ui.NonInteractive()}
	if s.GOOS != "darwin" {
		return MacAppNone
	}
	s.HaveSwiftc = swiftToolchainUsable(defaultMacAppDeps().Run)
	home, err := os.UserHomeDir()
	if err != nil {
		return MacAppNone
	}
	paths := macapp.DefaultPaths(home)
	s.InstalledHash, s.Installed = macapp.InstalledHash(paths.App)
	for _, old := range paths.OldApps {
		if pathExists(old) {
			s.OldInstalled = true
		}
	}
	if s.SourceHash, err = macapp.SourceHash(macapp.Source); err != nil {
		return MacAppNone
	}
	return decideMacApp(s)
}

// swiftToolchainUsable reports whether the developer tools are installed.
// It cannot just look for swiftc: /usr/bin/swiftc is an xcrun shim present
// on every Mac, and running it without the tools pops Apple's "install
// developer tools" dialog and fails. `xcode-select -p` shows no dialog; it
// exits non-zero when no developer directory is set.
func swiftToolchainUsable(run macapp.Runner) bool {
	out, err := run("xcode-select", "-p")
	return err == nil && len(bytes.TrimSpace(out)) > 0
}

type macAppDeps struct {
	Paths    macapp.Paths
	LookPath func(string) (string, error)
	Run      macapp.Runner
	Confirm  func(string, bool) bool
	// Sleep is used while waiting for the app to quit; nil means time.Sleep.
	Sleep func(time.Duration)
}

func defaultMacAppDeps() macAppDeps {
	home, _ := os.UserHomeDir()
	return macAppDeps{
		Paths:    macapp.DefaultPaths(home),
		LookPath: exec.LookPath,
		Run: func(name string, args ...string) ([]byte, error) {
			return exec.Command(name, args...).CombinedOutput()
		},
		Confirm: confirmDefault,
	}
}

func runMacAppStep(a MacAppAction, d macAppDeps) error {
	if a != MacAppOfferInstall && a != MacAppRebuild && a != MacAppKeep {
		return nil
	}
	// The question defaults to yes, so --yes (how `make install` runs setup)
	// keeps the app.
	if a == MacAppKeep || a == MacAppRebuild {
		if !d.Confirm(macAppKeepPrompt, true) {
			return UninstallMacApp(d)
		}
		if a == MacAppKeep {
			// Nothing is built, so only sweep when the new bundle is there:
			// otherwise the old one is the user's only app (no Swift
			// toolchain to migrate it with).
			if pathExists(filepath.Clean(d.Paths.App)) {
				if err := refreshLaunchAgent(filepath.Clean(d.Paths.App), filepath.Clean(d.Paths.LaunchAgent)); err != nil {
					return err
				}
				removeOldMacApps(d)
			} else {
				for _, old := range d.Paths.OldApps {
					if pathExists(old) {
						fmt.Printf("  %s The old %s can only be migrated once a Swift toolchain is installed\n",
							ui.Yellow("!"), ui.ShortPath(filepath.Clean(old)))
					}
				}
			}
			return nil
		}
	}
	app := filepath.Clean(d.Paths.App)
	agent := filepath.Clean(d.Paths.LaunchAgent)

	if a == MacAppOfferInstall {
		if !d.Confirm(macAppInstallPrompt, true) {
			return nil
		}
		if err := buildMacApp(app, d); err != nil {
			return err
		}
		if d.Confirm("Start it at login?", true) {
			if err := writeLaunchAgent(app, agent); err != nil {
				return err
			}
			fmt.Printf("  %s Will start at login\n", ui.Green("✓"))
		}
		if out, err := d.Run("open", app); err != nil {
			return fmt.Errorf("starting the app: %w: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	}

	// Rebuild: remember whether it is running before the bundle is swapped.
	running := macAppRunning(d)
	if err := buildMacApp(app, d); err != nil {
		return err
	}
	// Keep the login choice: only refresh a plist that already exists.
	if err := refreshLaunchAgent(app, agent); err != nil {
		return err
	}
	// Only now, with the new bundle in place and the login item pointing at
	// it, is the old bundle safe to remove: a failed build above leaves the
	// user their old app.
	removeOldMacApps(d)
	if running {
		gone := quitMacApp(d)
		if out, err := d.Run("open", app); err != nil {
			return fmt.Errorf("restarting the app: %w: %s", err, strings.TrimSpace(string(out)))
		}
		if gone {
			fmt.Printf("  %s Restarted the mac app\n", ui.Green("✓"))
		} else {
			fmt.Printf("  %s The old build of the mac app is still running; quit it and reopen %s\n",
				ui.Yellow("!"), ui.ShortPath(app))
		}
	}
	return nil
}

// refreshLaunchAgent points an existing login item at app. It never creates
// one: the user's login choice is kept.
func refreshLaunchAgent(app, agent string) error {
	cur, err := os.ReadFile(agent)
	if err != nil {
		return nil
	}
	if bytes.Equal(cur, macapp.LaunchAgentPlist(app)) {
		return nil
	}
	return writeLaunchAgent(app, agent)
}

// removeOldMacApps deletes bundles under the old names. A failure only warns:
// the old bundle is clutter, not a reason to abort setup.
func removeOldMacApps(d macAppDeps) {
	for _, old := range d.Paths.OldApps {
		old = filepath.Clean(old)
		if !pathExists(old) {
			continue
		}
		if err := os.RemoveAll(old); err != nil {
			fmt.Printf("  %s Could not remove the old %s: %v\n", ui.Yellow("!"), ui.ShortPath(old), err)
			continue
		}
		fmt.Printf("  %s Removed the old %s\n", ui.Green("✓"), ui.ShortPath(old))
	}
}

// lsregisterPath is Launch Services' private registration tool.
const lsregisterPath = "/System/Library/Frameworks/CoreServices.framework/" +
	"Frameworks/LaunchServices.framework/Support/lsregister"

func buildMacApp(app string, d macAppDeps) error {
	if err := macapp.Build(macapp.Source, app, d.Run); err != nil {
		return fmt.Errorf("building the app: %w", err)
	}
	fmt.Printf("  %s Built %s\n", ui.Green("✓"), ui.ShortPath(app))
	registerMacApp(app, d)
	return nil
}

// registerMacApp tells Launch Services about the bundle that was just built.
//
// This is what notifications need, and it is the location that decides it, not
// the code: the identical bundle in an unregistered place is refused instantly
// with UNErrorDomain 1 ("Notifications are not allowed for this application")
// and shows no permission prompt at all. Registering it is what turns that
// into a real prompt. Build swaps a new bundle in behind the same path on
// every rebuild, so this runs every time rather than once at first install.
//
// A failure only warns. Everything else about the app still works, and losing
// notifications is not a reason to abort setup.
func registerMacApp(app string, d macAppDeps) {
	if out, err := d.Run(lsregisterPath, "-f", app); err != nil {
		fmt.Printf("  %s Could not register %s with Launch Services, so it may not be able to "+
			"show notifications: %v: %s\n",
			ui.Yellow("!"), ui.ShortPath(app), err, strings.TrimSpace(string(out)))
	}
}

func writeLaunchAgent(app, agent string) error {
	if err := os.MkdirAll(filepath.Dir(agent), 0o755); err != nil {
		return err
	}
	return os.WriteFile(agent, macapp.LaunchAgentPlist(app), 0o644)
}

// macAppRunning reports whether pgrep finds the app's process.
func macAppRunning(d macAppDeps) bool {
	out, err := d.Run("pgrep", "-x", macapp.ExecName)
	return err == nil && len(bytes.TrimSpace(out)) > 0
}

// quitMacApp sends SIGTERM to the app's processes and waits briefly for them
// to go, reporting whether they did. It signals directly rather than sending
// an Apple Event (`osascript -e 'quit app ...'`), which can raise the macOS
// Automation consent prompt.
func quitMacApp(d macAppDeps) (gone bool) {
	out, err := d.Run("pgrep", "-x", macapp.ExecName)
	if err != nil {
		return true
	}
	var pids []string
	for _, f := range strings.Fields(string(out)) {
		if isPID(f) {
			pids = append(pids, f)
		}
	}
	if len(pids) == 0 {
		return true
	}
	_, _ = d.Run("kill", append([]string{"-TERM"}, pids...)...)
	sleep := d.Sleep
	if sleep == nil {
		sleep = time.Sleep
	}
	for i := 0; i < 15; i++ {
		if !macAppRunning(d) {
			return true
		}
		sleep(200 * time.Millisecond)
	}
	return !macAppRunning(d)
}

func isPID(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func pathExists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

// macAppBundles lists the current bundle path and every old one.
func macAppBundles(p macapp.Paths) []string {
	return append([]string{p.App}, p.OldApps...)
}

// PreviewMacAppUninstall prints what UninstallMacApp would remove and reports
// whether there is anything.
func PreviewMacAppUninstall(p macapp.Paths) (any bool) {
	for _, app := range macAppBundles(p) {
		if pathExists(app) {
			fmt.Printf("  • Remove the mac app: %s\n", ui.ShortPath(app))
			any = true
		}
	}
	if pathExists(p.LaunchAgent) {
		fmt.Printf("  • Remove its login item: %s\n", ui.ShortPath(p.LaunchAgent))
		any = true
	}
	return any
}

// UninstallMacApp quits the app and removes it, its login item and its web
// view data. Missing pieces are not errors.
func UninstallMacApp(d macAppDeps) error {
	agent := filepath.Clean(d.Paths.LaunchAgent)
	installed := false
	for _, b := range macAppBundles(d.Paths) {
		installed = installed || pathExists(b)
	}
	if installed || pathExists(agent) {
		if macAppRunning(d) {
			if !quitMacApp(d) {
				fmt.Printf("  %s The mac app is still running; quit it yourself\n", ui.Yellow("!"))
			}
		}
		// The agent is usually not loaded, so a failure here is expected.
		_, _ = d.Run("launchctl", "bootout", fmt.Sprintf("gui/%d/%s", os.Getuid(), macapp.BundleID))
	}
	targets := []string{agent}
	for _, b := range macAppBundles(d.Paths) {
		targets = append(targets, filepath.Clean(b))
	}
	targets = append(targets, filepath.Clean(d.Paths.WebKitData))
	for _, p := range targets {
		if !pathExists(p) {
			continue
		}
		if err := os.RemoveAll(p); err != nil {
			return fmt.Errorf("removing %s: %w", p, err)
		}
		fmt.Printf("  %s Removed %s\n", ui.Green("✓"), ui.ShortPath(p))
	}
	return nil
}

// MacAppUninstallPreview previews the real machine's mac app removal,
// under its own heading. False on non-macOS or when nothing is installed.
func MacAppUninstallPreview() bool {
	if runtime.GOOS != "darwin" {
		return false
	}
	p := defaultMacAppDeps().Paths
	found := pathExists(p.LaunchAgent)
	for _, b := range macAppBundles(p) {
		found = found || pathExists(b)
	}
	if !found {
		return false
	}
	fmt.Println(ui.Bold("worktree setup --uninstall-mac-app will:"))
	return PreviewMacAppUninstall(p)
}

// MacAppUninstall removes the real machine's mac app.
func MacAppUninstall() error { return UninstallMacApp(defaultMacAppDeps()) }
