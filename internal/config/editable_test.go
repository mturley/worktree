package config

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const sample = `# my worktree config
worktrees_base: ~/.worktrees # where they go
custom_key: keep-me
jira:
    projects:
        - ABC
ui:
    password: secret
    allowed_hosts:
        - host.local
    tls:
        cert_file: ~/c.pem
        key_file: ~/k.pem
`

func writeSample(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(p, []byte(sample), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestReadEditableKeepsTildeAndIgnoresEnv(t *testing.T) {
	t.Setenv("WORKTREES_BASE", "/elsewhere")
	p := writeSample(t)
	got, pwSet, err := ReadEditable(p)
	if err != nil {
		t.Fatal(err)
	}
	want := Editable{
		WorktreesBase: "~/.worktrees",
		JiraProjects:  []string{"ABC"},
		HTTPSPort:     DefaultHTTPSPort,
		AllowedHosts:  []string{"host.local"},
		TLSCertFile:   "~/c.pem",
		TLSKeyFile:    "~/k.pem",
		// Every watcher on: present but empty, so callers can index it.
		WatchersDisabled: map[string]bool{},
		NotifyCommand:    DefaultNotifyCommand,
		BackgroundFetch:  true,
		FetchInterval:    DefaultFetchInterval,
	}
	if !reflect.DeepEqual(got, want) || !pwSet {
		t.Fatalf("got %+v pwSet=%v", got, pwSet)
	}
}

func TestReadEditableMissingFile(t *testing.T) {
	got, pwSet, err := ReadEditable(filepath.Join(t.TempDir(), "nope.yaml"))
	if err != nil || pwSet || got.HTTPSPort != DefaultHTTPSPort {
		t.Fatalf("got %+v pwSet=%v err=%v", got, pwSet, err)
	}
}

func TestWriteEditablePreservesCommentsAndUnknownKeys(t *testing.T) {
	p := writeSample(t)
	cur, _, _ := ReadEditable(p)
	cur.Editor = "zed"
	cur.JiraProjects = []string{"ABC", "DEF"}
	changed, err := WriteEditable(p, cur)
	if err != nil || !changed {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
	data, _ := os.ReadFile(p)
	s := string(data)
	for _, want := range []string{"# my worktree config", "# where they go", "custom_key: keep-me", "password: secret", "editor: zed", "- DEF", "worktrees_base: ~/.worktrees"} {
		if !strings.Contains(s, want) {
			t.Errorf("file lost %q:\n%s", want, s)
		}
	}
	if info, _ := os.Stat(p); info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %o", info.Mode().Perm())
	}
}

func TestWriteEditableNoChangeDoesNotRewrite(t *testing.T) {
	p := writeSample(t)
	cur, _, _ := ReadEditable(p)
	changed, err := WriteEditable(p, cur)
	if err != nil || changed {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
	data, _ := os.ReadFile(p)
	if string(data) != sample {
		t.Fatalf("file rewritten:\n%s", data)
	}
}

func TestWriteEditableDefaultsDeleteKeys(t *testing.T) {
	p := writeSample(t)
	cur, _, _ := ReadEditable(p)
	cur.JiraProjects = nil
	cur.AllowedHosts = nil
	cur.HTTPSPort = DefaultHTTPSPort
	cur.CmuxFeaturesDisabled = true
	cur.CmuxUITabDisabled = true
	cur.PortScanDisabled = true
	cur.RemoteAccessDisabled = true
	if _, err := WriteEditable(p, cur); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := ReadEditable(p); !got.RemoteAccessDisabled {
		t.Fatal("remote_access_disabled not written")
	}
	if got, _, _ := ReadEditable(p); !got.PortScanDisabled {
		t.Fatal("port_scan_disabled not written")
	}
	if got, _, _ := ReadEditable(p); !got.CmuxUITabDisabled {
		t.Fatal("cmux_ui_tab_disabled not written")
	}
	if d, _ := os.ReadFile(p); !strings.Contains(string(d), "cmux_ui_tab_disabled: true") {
		t.Fatalf("file:\n%s", d)
	}
	if d, _ := os.ReadFile(p); !strings.Contains(string(d), "port_scan_disabled: true") {
		t.Fatalf("file:\n%s", d)
	}
	cur.CmuxFeaturesDisabled = false
	cur.CmuxUITabDisabled = false
	cur.PortScanDisabled = false
	cur.RemoteAccessDisabled = false
	if _, err := WriteEditable(p, cur); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(p)
	s := string(data)
	for _, gone := range []string{"projects", "allowed_hosts", "https_port", "cmux_features_disabled", "cmux_ui_tab_disabled", "port_scan_disabled", "remote_access_disabled"} {
		if strings.Contains(s, gone) {
			t.Errorf("%s should be removed:\n%s", gone, s)
		}
	}
	for _, keep := range []string{"password: secret", "custom_key: keep-me"} {
		if !strings.Contains(s, keep) {
			t.Errorf("file lost %q:\n%s", keep, s)
		}
	}
	if strings.Contains(s, "jira:") {
		t.Errorf("an emptied jira mapping should be removed:\n%s", s)
	}
}

// A watcher is written only as `false` when turned off, and re-enabling
// deletes the key (and the emptied watchers mapping).
func TestWriteEditableWatchers(t *testing.T) {
	p := writeSample(t)
	cur, _, _ := ReadEditable(p)
	for _, svc := range Services {
		if !cur.WatcherEnabled(svc) {
			t.Fatalf("%s should default to enabled", svc)
		}
	}
	cur.WatchersDisabled = map[string]bool{ServiceJira: true, ServiceSlack: true}
	if _, err := WriteEditable(p, cur); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(p)
	if s := string(data); !strings.Contains(s, "watchers:\n    jira: false\n    slack: false\n") || strings.Contains(s, "github:") {
		t.Fatalf("unexpected watchers block:\n%s", s)
	}
	got, _, _ := ReadEditable(p)
	if got.WatcherEnabled(ServiceJira) || got.WatcherEnabled(ServiceSlack) || !got.WatcherEnabled(ServiceGitHub) {
		t.Fatalf("read back %+v", got.WatchersDisabled)
	}
	got.WatchersDisabled = map[string]bool{}
	if _, err := WriteEditable(p, got); err != nil {
		t.Fatal(err)
	}
	data, _ = os.ReadFile(p)
	if strings.Contains(string(data), "watchers") {
		t.Fatalf("re-enabling should remove the watchers mapping:\n%s", data)
	}
}

func TestWatchersConfigEnabled(t *testing.T) {
	var w WatchersConfig
	w.SetEnabled(ServiceGitHub, false)
	if w.Enabled(ServiceGitHub) || !w.Enabled(ServiceJira) {
		t.Fatalf("%+v", w)
	}
	w.SetEnabled(ServiceGitHub, true)
	if w.GitHub != nil {
		t.Fatal("enabling should clear the key, not write true")
	}
}

func TestWriteEditableCreatesFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "d", "config.yaml")
	if _, err := WriteEditable(p, Editable{Editor: "vim", HTTPSPort: 9000}); err != nil {
		t.Fatal(err)
	}
	got, _, _ := ReadEditable(p)
	if got.Editor != "vim" || got.HTTPSPort != 9000 {
		t.Fatalf("got %+v", got)
	}
}

func TestWriteEditableIsAtomicAndOwnerOnly(t *testing.T) {
	p := writeSample(t)
	if err := os.Chmod(p, 0o644); err != nil {
		t.Fatal(err)
	}
	cur, _, _ := ReadEditable(p)
	cur.Editor = "zed"
	if _, err := WriteEditable(p, cur); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(p); info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %o", info.Mode().Perm())
	}
	entries, _ := os.ReadDir(filepath.Dir(p))
	if len(entries) != 1 {
		t.Errorf("leftover files: %v", entries)
	}
}

func TestSetPassword(t *testing.T) {
	p := writeSample(t)
	if err := SetPassword(p, "new-pw"); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(p)
	if !strings.Contains(string(data), "password: new-pw") || !strings.Contains(string(data), "# my worktree config") {
		t.Fatalf("got:\n%s", data)
	}
}

func TestWriteEditableNotifications(t *testing.T) {
	p := writeSample(t)
	e, _, err := ReadEditable(p)
	if err != nil {
		t.Fatal(err)
	}
	if e.NotificationsDisabled || e.NotifyCommandEnabled || e.NotifyCommand != DefaultNotifyCommand {
		t.Fatalf("defaults: %+v", e)
	}
	e.NotificationsDisabled = true
	e.NotifyCommandEnabled = true
	e.NotifyCommand = `echo "$event"`
	if _, err := WriteEditable(p, e); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(p)
	for _, want := range []string{"notifications:", "disabled: true", "command_enabled: true", `command: echo "$event"`} {
		if !strings.Contains(string(raw), want) {
			t.Fatalf("missing %q in:\n%s", want, raw)
		}
	}
	got, _, _ := ReadEditable(p)
	if !reflect.DeepEqual(got, e) {
		t.Fatalf("round trip: got %+v want %+v", got, e)
	}
	// Back to defaults: the whole section goes, including the default command.
	e.NotificationsDisabled, e.NotifyCommandEnabled, e.NotifyCommand = false, false, DefaultNotifyCommand
	if _, err := WriteEditable(p, e); err != nil {
		t.Fatal(err)
	}
	raw, _ = os.ReadFile(p)
	if strings.Contains(string(raw), "notifications") {
		t.Fatalf("section left behind:\n%s", raw)
	}
}

func TestNotificationsEffectiveCommand(t *testing.T) {
	cases := []struct {
		n    NotificationsConfig
		want string
	}{
		{NotificationsConfig{}, ""},
		{NotificationsConfig{CommandEnabled: true}, DefaultNotifyCommand},
		{NotificationsConfig{CommandEnabled: true, Command: "x"}, "x"},
		{NotificationsConfig{CommandEnabled: true, Command: "x", Disabled: true}, ""},
	}
	for _, c := range cases {
		if got := c.n.EffectiveCommand(); got != c.want {
			t.Errorf("%+v: got %q want %q", c.n, got, c.want)
		}
	}
}

func TestWatcherAuthPathFollowsXDG(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	if got, want := WatcherAuthPath(), filepath.Join(dir, "worktree", "watcher-auth.yaml"); got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

const watcherPrefsSample = `# my config
custom_key: keep-me
github:
    bot_usernames: ["*ci-bot*"]
jira:
    projects: [A]
    bot_usernames: [Automation for Jira]
    custom_fields: {epic_key: customfield_10014}
`

func writeFile(t *testing.T, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestEditableReadsWatcherPrefs(t *testing.T) {
	got, _, err := ReadEditable(writeFile(t, watcherPrefsSample))
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got.GitHubBotUsernames, []string{"*ci-bot*"}) || !got.HasGitHubBlock ||
		!reflect.DeepEqual(got.JiraBotUsernames, []string{"Automation for Jira"}) ||
		!reflect.DeepEqual(got.JiraCustomFields, map[string]string{"epic_key": "customfield_10014"}) {
		t.Fatalf("got %+v", got)
	}
}

func TestWriteEditableWatcherPrefsKeepsComments(t *testing.T) {
	p := writeFile(t, watcherPrefsSample)
	e, _, _ := ReadEditable(p)
	e.JiraCustomFields = map[string]string{"sprint": "customfield_1", "epic_key": "customfield_10014"}
	if changed, err := WriteEditable(p, e); err != nil || !changed {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
	b, _ := os.ReadFile(p)
	s := string(b)
	if !strings.Contains(s, "# my config") || !strings.Contains(s, "custom_key: keep-me") ||
		!strings.Contains(s, "sprint: customfield_1") {
		t.Fatalf("lost content:\n%s", s)
	}
	back, _, _ := ReadEditable(p)
	if !reflect.DeepEqual(back.JiraCustomFields, e.JiraCustomFields) {
		t.Fatalf("got %+v", back.JiraCustomFields)
	}
	e.JiraCustomFields = nil
	WriteEditable(p, e)
	b, _ = os.ReadFile(p)
	if strings.Contains(string(b), "custom_fields") {
		t.Fatalf("custom_fields not deleted:\n%s", b)
	}
}

func TestWriteEditableClearedGitHubBotsKeepsBlock(t *testing.T) {
	p := writeFile(t, watcherPrefsSample)
	e, _, _ := ReadEditable(p)
	e.GitHubBotUsernames = nil
	if _, err := WriteEditable(p, e); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	if !strings.Contains(string(b), "bot_usernames: []") {
		t.Fatalf("want empty list kept:\n%s", b)
	}
	back, _, _ := ReadEditable(p)
	if !back.HasGitHubBlock || len(back.GitHubBotUsernames) != 0 {
		t.Fatalf("got %+v", back)
	}
}

func TestWriteEditableEmptyGitHubBotsNoBlock(t *testing.T) {
	p := writeFile(t, "custom_key: x\n")
	e, _, _ := ReadEditable(p)
	e.GitHubBotUsernames = []string{}
	e.JiraCustomFields = map[string]string{"a": "b"}
	if _, err := WriteEditable(p, e); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	if strings.Contains(string(b), "github") {
		t.Fatalf("unexpected github key:\n%s", b)
	}
}

// A bare `github:` or `jira:` (a null value) is filled like an empty block,
// keeping its comment, rather than failing as "not a mapping".
func TestWriteEditableFillsNullBlocks(t *testing.T) {
	t.Parallel()
	p := writeFile(t, "custom_key: x\ngithub: # bots\njira:\n")
	e, _, err := ReadEditable(p)
	if err != nil {
		t.Fatal(err)
	}
	e.GitHubBotUsernames = []string{"bot-a"}
	e.JiraBotUsernames = []string{"bot-b"}
	e.JiraCustomFields = map[string]string{"story_points": "customfield_1"}
	e.JiraProjects = []string{"ABC"}
	if _, err := WriteEditable(p, e); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	if !strings.Contains(string(b), "# bots") || !strings.Contains(string(b), "custom_key: x") {
		t.Fatalf("comment or unknown key lost:\n%s", b)
	}
	back, _, err := ReadEditable(p)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(back.GitHubBotUsernames, []string{"bot-a"}) ||
		!reflect.DeepEqual(back.JiraBotUsernames, []string{"bot-b"}) ||
		back.JiraCustomFields["story_points"] != "customfield_1" ||
		!reflect.DeepEqual(back.JiraProjects, []string{"ABC"}) {
		t.Fatalf("round trip = %+v\n%s", back, b)
	}
}
