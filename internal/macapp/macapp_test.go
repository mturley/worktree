package macapp

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/mturley/worktree/internal/config"
)

func sampleFS() fstest.MapFS {
	return fstest.MapFS{
		"main.swift":        {Data: []byte("print(1)\n")},
		"AppDelegate.swift": {Data: []byte("class A {}\n")},
		"Info.plist.tmpl":   {Data: []byte(testPlistTemplate)},
	}
}

const testPlistTemplate = `<plist><dict>
<key>CFBundleIdentifier</key><string>{{.BundleID}}</string>
<key>CFBundleExecutable</key><string>{{.ExecName}}</string>
<key>WorktreeServerURL</key><string>{{.ServerURL}}</string>
<key>WorktreeSourceHash</key><string>{{.SourceHash}}</string>
</dict></plist>
`

func mustHash(t *testing.T, fsys fs.FS) string {
	t.Helper()
	h, err := SourceHash(fsys)
	if err != nil {
		t.Fatalf("SourceHash: %v", err)
	}
	return h
}

func TestServerURLUsesDefaultPort(t *testing.T) {
	t.Parallel()
	if want := "http://127.0.0.1:" + strconv.Itoa(config.DefaultHTTPPort); ServerURL != want {
		t.Fatalf("ServerURL = %q, want %q", ServerURL, want)
	}
}

func TestSourceHashStable(t *testing.T) {
	t.Parallel()
	a, b := mustHash(t, sampleFS()), mustHash(t, sampleFS())
	if a != b {
		t.Fatalf("hash not stable: %s vs %s", a, b)
	}
	if !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(a) {
		t.Fatalf("hash %q is not 64 hex chars", a)
	}
}

func TestSourceHashChangesWithAnyFile(t *testing.T) {
	t.Parallel()
	base := mustHash(t, sampleFS())

	changed := sampleFS()
	changed["main.swift"] = &fstest.MapFile{Data: []byte("print(2)\n")}

	added := sampleFS()
	added["StatusIcon.swift"] = &fstest.MapFile{Data: []byte("")}

	renamed := sampleFS()
	renamed["Main.swift"] = renamed["main.swift"]
	delete(renamed, "main.swift")

	for name, fsys := range map[string]fstest.MapFS{"changed": changed, "added": added, "renamed": renamed} {
		if mustHash(t, fsys) == base {
			t.Errorf("%s: hash did not change", name)
		}
	}
}

func TestSourceHashEmbedded(t *testing.T) {
	t.Parallel()
	full := mustHash(t, Source)

	without := fstest.MapFS{}
	err := fs.WalkDir(Source, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || p == "main.swift" {
			return err
		}
		data, err := fs.ReadFile(Source, p)
		without[p] = &fstest.MapFile{Data: data}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fs.Stat(Source, "main.swift"); err != nil {
		t.Fatalf("embedded source has no main.swift: %v", err)
	}
	if mustHash(t, without) == full {
		t.Fatal("hash does not cover main.swift")
	}
}

func writeBundle(t *testing.T, plist string) string {
	t.Helper()
	app := filepath.Join(t.TempDir(), AppName)
	if err := os.MkdirAll(filepath.Join(app, "Contents"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(app, "Contents", "Info.plist"), []byte(plist), 0o644); err != nil {
		t.Fatal(err)
	}
	return app
}

func TestInstalledHash(t *testing.T) {
	t.Parallel()
	app := writeBundle(t, "<dict>\n\t<key>WorktreeSourceHash</key>\n\t<string>abc123</string>\n</dict>")
	if h, ok := InstalledHash(app); !ok || h != "abc123" {
		t.Errorf("with key: got (%q, %v), want (abc123, true)", h, ok)
	}
	if h, ok := InstalledHash(filepath.Join(t.TempDir(), "missing.app")); ok || h != "" {
		t.Errorf("no bundle: got (%q, %v), want (\"\", false)", h, ok)
	}
	noKey := writeBundle(t, "<dict><key>CFBundleIdentifier</key><string>x</string></dict>")
	if h, ok := InstalledHash(noKey); ok || h != "" {
		t.Errorf("no key: got (%q, %v), want (\"\", false)", h, ok)
	}
}

// fakeSwiftc records its arguments and stands in for every command Build
// runs: swiftc and iconutil write the file named after -o, the built
// executable's --write-iconset run fills the iconset directory, and codesign
// does nothing.
func fakeSwiftc(calls *[][]string) Runner {
	return func(name string, args ...string) ([]byte, error) {
		*calls = append(*calls, append([]string{name}, args...))
		if name == "codesign" {
			return nil, nil
		}
		if len(args) == 2 && args[0] == "--write-iconset" {
			return nil, os.WriteFile(filepath.Join(args[1], "icon_16x16.png"), []byte("png"), 0o644)
		}
		for i, a := range args {
			if a == "-o" && i+1 < len(args) {
				return nil, os.WriteFile(args[i+1], []byte("binary"), 0o755)
			}
		}
		return nil, errors.New("no -o")
	}
}

// commandNames is the runner's calls reduced to the command each ran.
func commandNames(calls [][]string) []string {
	var out []string
	for _, c := range calls {
		out = append(out, filepath.Base(c[0]))
	}
	return out
}

// buildCommands is what a successful Build runs, in order: compile, draw the
// icon with what was just compiled, pack it, then sign the finished bundle.
var buildCommands = []string{"swiftc", ExecName, "iconutil", "codesign"}

func TestBuildRunsSwiftcAndWritesPlist(t *testing.T) {
	t.Parallel()
	fsys := sampleFS()
	app := filepath.Join(t.TempDir(), "Applications", AppName)
	var calls [][]string
	if err := Build(fsys, app, fakeSwiftc(&calls)); err != nil {
		t.Fatalf("Build: %v", err)
	}
	if got := commandNames(calls); !slices.Equal(got, buildCommands) {
		t.Fatalf("commands = %v, want %v", got, buildCommands)
	}
	args := calls[0]
	if len(args) < 4 || !slices.Equal(args[:3], []string{"swiftc", "-O", "-o"}) {
		t.Fatalf("args = %v, want to start with swiftc -O -o", args)
	}
	for _, f := range []string{"main.swift", "AppDelegate.swift"} {
		if !slices.ContainsFunc(args, func(a string) bool { return filepath.Base(a) == f }) {
			t.Errorf("args %v do not include %s", args, f)
		}
	}
	if bin, err := os.ReadFile(filepath.Join(app, "Contents", "MacOS", ExecName)); err != nil || string(bin) != "binary" {
		t.Errorf("executable not in bundle: %q, %v", bin, err)
	}
	plist, err := os.ReadFile(filepath.Join(app, "Contents", "Info.plist"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{BundleID, "http://127.0.0.1:8475", mustHash(t, fsys), ExecName} {
		if !strings.Contains(string(plist), want) {
			t.Errorf("Info.plist does not contain %q:\n%s", want, plist)
		}
	}
	if h, ok := InstalledHash(app); !ok || h != mustHash(t, fsys) {
		t.Errorf("InstalledHash after Build = (%q, %v)", h, ok)
	}
	entries, _ := os.ReadDir(filepath.Dir(app))
	if len(entries) != 1 {
		t.Errorf("leftovers beside the app: %v", entries)
	}
}

func TestBuildWithURLSubstitutesURL(t *testing.T) {
	t.Parallel()
	app := filepath.Join(t.TempDir(), AppName)
	var calls [][]string
	if err := BuildWithURL(sampleFS(), app, "http://127.0.0.1:4121", fakeSwiftc(&calls)); err != nil {
		t.Fatalf("BuildWithURL: %v", err)
	}
	plist, _ := os.ReadFile(filepath.Join(app, "Contents", "Info.plist"))
	if !strings.Contains(string(plist), "<string>http://127.0.0.1:4121</string>") {
		t.Errorf("Info.plist lacks the URL:\n%s", plist)
	}
}

func TestBuildReplacesExistingApp(t *testing.T) {
	t.Parallel()
	app := filepath.Join(t.TempDir(), AppName)
	if err := os.MkdirAll(app, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(app, "old-marker"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	var calls [][]string
	if err := Build(sampleFS(), app, fakeSwiftc(&calls)); err != nil {
		t.Fatalf("Build: %v", err)
	}
	if _, err := os.Stat(filepath.Join(app, "old-marker")); !os.IsNotExist(err) {
		t.Errorf("old bundle content survived: %v", err)
	}
	if entries, _ := os.ReadDir(filepath.Dir(app)); len(entries) != 1 {
		t.Errorf("leftovers beside the app: %v", entries)
	}
}

func TestSwapInIgnoresFailedCleanup(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	app := filepath.Join(dir, "X.app")
	staging := filepath.Join(dir, "staging")
	// A read-only directory inside the old bundle makes RemoveAll fail.
	locked := filepath.Join(app, "locked")
	if err := os.MkdirAll(locked, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(locked, "f"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(locked, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(filepath.Join(staging+"-old", "locked"), 0o755) })
	if err := os.MkdirAll(staging, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(staging, "new"), []byte("new"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := swapIn(staging, app); err != nil {
		t.Fatalf("swapIn = %v, want nil once the new bundle is in place", err)
	}
	if _, err := os.Stat(filepath.Join(app, "new")); err != nil {
		t.Errorf("new bundle not in place: %v", err)
	}
	if _, err := os.Stat(staging + "-old"); err != nil {
		t.Skipf("old bundle was removed anyway (running as root?): %v", err)
	}
}

func TestBuildFailureKeepsOldApp(t *testing.T) {
	t.Parallel()
	app := filepath.Join(t.TempDir(), AppName)
	if err := os.MkdirAll(app, 0o755); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(app, "marker")
	if err := os.WriteFile(marker, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	fail := func(string, ...string) ([]byte, error) { return []byte("error: boom"), errors.New("exit 1") }
	err := Build(sampleFS(), app, fail)
	if err == nil {
		t.Fatal("Build succeeded with a failing compiler")
	}
	if !strings.Contains(err.Error(), "boom") {
		t.Errorf("error %q does not carry the compiler output", err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Errorf("old app was touched: %v", err)
	}
	if entries, _ := os.ReadDir(filepath.Dir(app)); len(entries) != 1 {
		t.Errorf("staging left behind: %v", entries)
	}
}

func TestLaunchAgentPlist(t *testing.T) {
	t.Parallel()
	app := "/Users/me/Applications/" + AppName
	got := string(LaunchAgentPlist(app))
	for _, want := range []string{
		"<key>Label</key>\n\t<string>me.turley.worktree.menubar</string>",
		"<string>" + app + "/Contents/MacOS/WorktreeMenuBar</string>",
		"<key>RunAtLoad</key>\n\t<true/>",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("plist lacks %q:\n%s", want, got)
		}
	}
	if esc := string(LaunchAgentPlist("/a&b<c>")); !strings.Contains(esc, "/a&amp;b&lt;c&gt;/Contents") {
		t.Errorf("path not escaped:\n%s", esc)
	}
}

// The LaunchAgent passes --at-login, which is how the app tells a login start
// (silent and dockless) from a manual one (a window and a Dock icon).
func TestLaunchAgentPassesAtLogin(t *testing.T) {
	t.Parallel()
	app := "/Users/me/Applications/" + AppName
	got := string(LaunchAgentPlist(app))
	want := "<string>" + app + "/Contents/MacOS/" + ExecName + "</string>\n\t\t<string>--at-login</string>"
	if !strings.Contains(got, want) {
		t.Errorf("plist does not pass --at-login after the executable:\n%s", got)
	}
}

// LoginItem.swift writes the same plist as LaunchAgentPlist, so setup and the
// app's "Open at login" item never fight over its bytes.
func TestLoginItemSwiftMatchesLaunchAgentPlist(t *testing.T) {
	t.Parallel()
	src, err := fs.ReadFile(Source, "LoginItem.swift")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`(?s)let body = """\n(.*?)\n"""`).FindSubmatch(src)
	if m == nil {
		t.Fatal(`LoginItem.swift has no 'let body = """' literal`)
	}
	app := "/Users/me/Applications/" + AppName
	swift := strings.ReplaceAll(string(m[1]), `\(executable)`, app+"/Contents/MacOS/"+ExecName) + "\n"
	if got := string(LaunchAgentPlist(app)); swift != got {
		t.Errorf("LoginItem.swift and LaunchAgentPlist differ:\nswift:\n%s\ngo:\n%s", swift, got)
	}
}

// The menu bar icon draws favicon.svg's monogram from a copy of its path
// data, so the two stay identical.
func TestMonogramMatchesFavicon(t *testing.T) {
	t.Parallel()
	svg, err := os.ReadFile(filepath.Join("..", "..", "ui", "public", "favicon.svg"))
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`<path [^>]*\bd="([^"]+)"`).FindSubmatch(svg)
	if m == nil {
		t.Fatal("favicon.svg has no path data")
	}
	swift, err := fs.ReadFile(Source, "StatusIcon.swift")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(swift), `"`+string(m[1])+`"`) {
		t.Error("StatusIcon.swift's monogramPath differs from ui/public/favicon.svg's path; copy it across")
	}
}

func TestBuildSignsBundleWithBundleID(t *testing.T) {
	t.Parallel()
	app := filepath.Join(t.TempDir(), AppName)
	var calls [][]string
	if err := Build(sampleFS(), app, fakeSwiftc(&calls)); err != nil {
		t.Fatal(err)
	}
	if got := commandNames(calls); !slices.Equal(got, buildCommands) {
		t.Fatalf("commands = %v, want %v", got, buildCommands)
	}
	got := calls[3][1:]
	if len(got) != 6 || strings.Join(got[:5], " ") != "--force -s - -i "+BundleID {
		t.Fatalf("codesign args = %v", got)
	}
	// It signs the staging bundle, beside appPath, before it is swapped in.
	if filepath.Dir(got[5]) != filepath.Dir(app) || got[5] == app {
		t.Errorf("codesign target = %q, want a staging bundle beside %q", got[5], app)
	}
}

func TestBuildFailsWhenCodesignFails(t *testing.T) {
	t.Parallel()
	app := filepath.Join(t.TempDir(), AppName)
	if err := os.MkdirAll(app, 0o755); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(app, "marker")
	if err := os.WriteFile(marker, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	var calls [][]string
	swift := fakeSwiftc(&calls)
	run := func(name string, args ...string) ([]byte, error) {
		if name == "codesign" {
			return []byte("sign boom"), errors.New("exit 1")
		}
		return swift(name, args...)
	}
	err := Build(sampleFS(), app, run)
	if err == nil || !strings.Contains(err.Error(), "codesign") || !strings.Contains(err.Error(), "sign boom") {
		t.Fatalf("err = %v, want a codesign error carrying its output", err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Errorf("old app was touched: %v", err)
	}
	if entries, _ := os.ReadDir(filepath.Dir(app)); len(entries) != 1 {
		t.Errorf("staging left behind: %v", entries)
	}
}

func TestDefaultPathsListsOldApps(t *testing.T) {
	t.Parallel()
	p := DefaultPaths("/h")
	if p.App != "/h/Applications/Worktree.app" || len(p.OldApps) != 1 || p.OldApps[0] != "/h/Applications/Worktree Menu Bar.app" {
		t.Errorf("paths = %+v", p)
	}
}

// plistString returns the string value of key in a rendered Info.plist.
func plistString(t *testing.T, plist []byte, key string) string {
	t.Helper()
	m := regexp.MustCompile(`<key>` + key + `</key>\s*<string>([^<]*)</string>`).FindSubmatch(plist)
	if m == nil {
		t.Fatalf("Info.plist has no string key %s", key)
	}
	return string(m[1])
}

func TestEmbeddedPlistNames(t *testing.T) {
	t.Parallel()
	plist, err := renderPlist(Source, ServerURL, "hash")
	if err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string]string{
		"CFBundleName":        "Worktree",
		"CFBundleDisplayName": "Worktree",
		// These two must never drift: the bundle ID carries the WebKit data
		// store, the LaunchAgent label and notification authorization; the
		// executable name is what setup's pgrep -x matches.
		"CFBundleIdentifier": "me.turley.worktree.menubar",
		"CFBundleExecutable": "WorktreeMenuBar",
		// What build.go names the .icns it packs into Contents/Resources.
		"CFBundleIconFile": iconFile,
	} {
		if got := plistString(t, plist, key); got != want {
			t.Errorf("%s = %q, want %q", key, got, want)
		}
	}
}

// The bundle gets an icon drawn by the app itself: build.go runs the
// executable swiftc just produced with --write-iconset and packs the result
// with iconutil, before the bundle is signed so the signature covers it.
func TestBuildWritesAnAppIcon(t *testing.T) {
	t.Parallel()
	app := filepath.Join(t.TempDir(), AppName)
	var calls [][]string
	if err := Build(sampleFS(), app, fakeSwiftc(&calls)); err != nil {
		t.Fatalf("Build: %v", err)
	}
	if got := commandNames(calls); !slices.Equal(got, buildCommands) {
		t.Fatalf("commands = %v, want %v", got, buildCommands)
	}

	// The icon is drawn by the executable swiftc wrote, not by some other copy.
	icon := calls[1]
	wantExec := filepath.Join(filepath.Dir(calls[0][3]), ExecName)
	if icon[0] != wantExec {
		t.Errorf("icon drawn by %q, want the freshly built %q", icon[0], wantExec)
	}
	if len(icon) != 3 || icon[1] != "--write-iconset" {
		t.Fatalf("icon args = %v, want --write-iconset <dir>", icon)
	}
	iconset := icon[2]
	if filepath.Ext(iconset) != ".iconset" {
		t.Errorf("iconset dir = %q, want a *.iconset directory (iconutil requires it)", iconset)
	}

	// iconutil packs that directory into the bundle's Resources.
	icns := filepath.Join(app, "Contents", "Resources", iconFile)
	wantArgs := []string{"iconutil", "-c", "icns", "-o"}
	if !slices.Equal(calls[2][:4], wantArgs) || calls[2][5] != iconset {
		t.Fatalf("iconutil args = %v, want %v <icns> %s", calls[2], wantArgs, iconset)
	}
	if _, err := os.Stat(icns); err != nil {
		t.Errorf("%s not in the bundle: %v", iconFile, err)
	}
	// Nothing is left in the staged bundle but the icon's final home.
	if _, err := os.Stat(iconset); !os.IsNotExist(err) {
		t.Errorf("the temporary iconset survived the build: %v", err)
	}
}

// A bundle whose icon could not be built must not ship: the source hash would
// be unchanged, so setup would never rebuild it.
func TestBuildFailsWhenTheIconFails(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, breaks, want string
	}{
		{"drawing", ExecName, "--write-iconset"},
		{"iconutil", "iconutil", "iconutil"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			app := filepath.Join(t.TempDir(), AppName)
			if err := os.MkdirAll(app, 0o755); err != nil {
				t.Fatal(err)
			}
			marker := filepath.Join(app, "marker")
			if err := os.WriteFile(marker, nil, 0o644); err != nil {
				t.Fatal(err)
			}
			var calls [][]string
			ok := fakeSwiftc(&calls)
			run := func(name string, args ...string) ([]byte, error) {
				if filepath.Base(name) == tc.breaks {
					return []byte("icon boom"), errors.New("exit 1")
				}
				return ok(name, args...)
			}
			err := Build(sampleFS(), app, run)
			if err == nil || !strings.Contains(err.Error(), "icon boom") {
				t.Fatalf("err = %v, want a failure carrying the command's output", err)
			}
			if names := commandNames(calls); slices.Contains(names, "codesign") {
				t.Errorf("the bundle was signed anyway: %v", names)
			}
			if _, err := os.Stat(marker); err != nil {
				t.Errorf("old app was touched: %v", err)
			}
			if entries, _ := os.ReadDir(filepath.Dir(app)); len(entries) != 1 {
				t.Errorf("staging left behind: %v", entries)
			}
		})
	}
}

// iconutil can exit 0 without writing anything readable; that must fail too,
// rather than ship a bundle whose CFBundleIconFile points at nothing.
func TestBuildFailsWhenIconutilWritesNothing(t *testing.T) {
	t.Parallel()
	app := filepath.Join(t.TempDir(), AppName)
	var calls [][]string
	ok := fakeSwiftc(&calls)
	run := func(name string, args ...string) ([]byte, error) {
		if name == "iconutil" {
			return nil, nil // exits 0, writes no .icns
		}
		return ok(name, args...)
	}
	err := Build(sampleFS(), app, run)
	if err == nil || !strings.Contains(err.Error(), iconFile) {
		t.Fatalf("err = %v, want a complaint about the missing %s", err, iconFile)
	}
	if _, err := os.Stat(app); !os.IsNotExist(err) {
		t.Errorf("a bundle was installed without an icon: %v", err)
	}
}

// The app icon is the favicon's tile, so its colour and corner radius are
// read off ui/public/favicon.svg here the way TestMonogramMatchesFavicon
// reads its path: the icon cannot drift from the favicon without this failing.
func TestAppIconTileMatchesFavicon(t *testing.T) {
	t.Parallel()
	svg, err := os.ReadFile(filepath.Join("..", "..", "ui", "public", "favicon.svg"))
	if err != nil {
		t.Fatal(err)
	}
	rect := regexp.MustCompile(`<rect width="(\d+)"[^>]*\brx="(\d+)"[^>]*\bfill="#([0-9a-f]{6})"`).FindSubmatch(svg)
	if rect == nil {
		t.Fatal("favicon.svg has no tile <rect> with a width, rx and fill")
	}
	swift, err := fs.ReadFile(Source, "StatusIcon.swift")
	if err != nil {
		t.Fatal(err)
	}
	radius := "CGFloat = " + string(rect[2]) + " / " + string(rect[1])
	if !strings.Contains(string(swift), radius) {
		t.Errorf("StatusIcon.swift's cornerFraction is not %q; favicon.svg's tile changed", radius)
	}
	hex := string(rect[3])
	for _, channel := range []string{hex[0:2], hex[2:4], hex[4:6]} {
		if !strings.Contains(string(swift), "0x"+channel+" / 255.0") {
			t.Errorf("StatusIcon.swift's faviconPurple has no 0x%s channel; favicon.svg's tile is #%s", channel, hex)
		}
	}
}

// A cmux switch comes from the terminal, so the window it steers comes
// forward without taking the keystrokes with it: `surface` may order the
// window front and nothing else. Every call here either makes a window key or
// activates the app, which is `raise`'s job and the one thing `surface`
// exists not to do — and no test can watch a screen, so the invariant is
// pinned to the source.
func TestSurfaceNeverTakesFocus(t *testing.T) {
	t.Parallel()
	src, err := fs.ReadFile(Source, "FullWindow.swift")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`(?s)\n    func surface\(\) \{\n(.*?)\n    \}`).FindSubmatch(src)
	if m == nil {
		t.Fatal("FullWindow.swift has no surface() method")
	}
	body := string(m[1])
	if !strings.Contains(body, "orderFrontRegardless()") {
		t.Errorf("surface() does not call orderFrontRegardless():\n%s", body)
	}
	for _, call := range []string{"deminiaturize", "showWindow", "makeKey", "NSApp.activate"} {
		if strings.Contains(body, call) {
			t.Errorf("surface() calls %s, which takes focus:\n%s", call, body)
		}
	}
}
