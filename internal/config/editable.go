package config

import (
	"maps"
	"slices"
	"sort"

	"gopkg.in/yaml.v3"
)

// Editable is every non-secret key of config.yaml as written in the file:
// no ~ expansion and no environment overrides, so saving it back never
// rewrites a value the user didn't touch. The UI's settings modal edits it.
//
// When a key is added to Config, add it here (or to ui.password-style
// secret handling) and to the settings modal: internal/webui/settings_keys_test.go
// fails until you add it to settingsKeyPaths in internal/webui/settings_keys.go.
type Editable struct {
	WorktreesBase        string
	Editor               string
	JiraProjects         []string
	JiraAliasHosts       []string
	HTTPSPort            int
	AllowedHosts         []string
	TLSCertFile          string
	TLSKeyFile           string
	CmuxFeaturesDisabled bool
	// CmuxUITabDisabled drops the pinned worktree UI browser tab from new
	// cmux workspaces (ui.cmux_ui_tab_disabled).
	CmuxUITabDisabled    bool
	PortScanDisabled     bool
	RemoteAccessDisabled bool
	// WatchersDisabled holds the services (config.Services) whose watcher
	// is off; absent from the map means on.
	WatchersDisabled map[string]bool
	// NotifyCommandEnabled and NotifyCommand are notifications.*.
	// NotifyCommand reads as DefaultNotifyCommand when unset, and writing
	// the default (or "") deletes the key.
	NotificationsDisabled bool
	NotifyCommandEnabled  bool
	NotifyCommand         string
	// BackgroundFetch and FetchInterval are git.*. They read as true and
	// DefaultFetchInterval when unset, and writing those defaults deletes
	// the keys.
	BackgroundFetch bool
	FetchInterval   string
	// Watcher preferences. HasGitHubBlock is read-only: true when the
	// `github` key exists, so clearing its bot list keeps the block (an
	// absent block means the watcher's defaults; an empty list means none).
	GitHubBotUsernames []string
	HasGitHubBlock     bool
	JiraBotUsernames   []string
	JiraCustomFields   map[string]string
}

// WatcherEnabled reports whether svc's watcher is on.
func (e Editable) WatcherEnabled(svc string) bool { return !e.WatchersDisabled[svc] }

// ReadEditable reads path's editable values, and whether ui.password is set.
// A missing file yields defaults. HTTPSPort is DefaultHTTPSPort when unset.
func ReadEditable(path string) (Editable, bool, error) {
	doc, err := readDoc(path)
	if err != nil {
		return Editable{}, false, err
	}
	return editableFromDoc(doc)
}

// editableFromDoc extracts the editable values from an already-parsed doc.
func editableFromDoc(doc *yaml.Node) (Editable, bool, error) {
	var raw Config
	if err := doc.Decode(&raw); err != nil {
		return Editable{}, false, err
	}
	e := Editable{
		WorktreesBase:         raw.WorktreesBase,
		Editor:                raw.Editor,
		JiraProjects:          raw.Jira.Projects,
		JiraAliasHosts:        raw.Jira.AliasHosts,
		HTTPSPort:             raw.UI.HTTPSPort,
		AllowedHosts:          raw.UI.AllowedHosts,
		TLSCertFile:           raw.UI.TLS.CertFile,
		TLSKeyFile:            raw.UI.TLS.KeyFile,
		CmuxFeaturesDisabled:  raw.UI.CmuxFeaturesDisabled,
		CmuxUITabDisabled:     raw.UI.CmuxUITabDisabled,
		PortScanDisabled:      raw.UI.PortScanDisabled,
		RemoteAccessDisabled:  raw.UI.RemoteAccessDisabled,
		WatchersDisabled:      map[string]bool{},
		NotificationsDisabled: raw.Notifications.Disabled,
		NotifyCommandEnabled:  raw.Notifications.CommandEnabled,
		NotifyCommand:         raw.Notifications.Command,
	}
	if raw.GitHub != nil {
		e.GitHubBotUsernames = raw.GitHub.BotUsernames
	}
	e.HasGitHubBlock = lookup(doc.Content[0], "github") != nil
	e.JiraBotUsernames = raw.Jira.BotUsernames
	e.JiraCustomFields = raw.Jira.CustomFields
	e.BackgroundFetch = raw.Git.FetchEnabled()
	e.FetchInterval = raw.Git.FetchInterval
	if e.FetchInterval == "" {
		e.FetchInterval = DefaultFetchInterval
	}
	if e.NotifyCommand == "" {
		e.NotifyCommand = DefaultNotifyCommand
	}
	for _, svc := range Services {
		if !raw.Watchers.Enabled(svc) {
			e.WatchersDisabled[svc] = true
		}
	}
	if e.HTTPSPort == 0 {
		e.HTTPSPort = DefaultHTTPSPort
	}
	return e, raw.UI.Password != "", nil
}

// WriteEditable writes the fields of next that differ from the file, and
// nothing else. Zero/default values delete their key (and any mapping left
// empty). changed is false, and the file untouched, when nothing differs.
func WriteEditable(path string, next Editable) (bool, error) {
	doc, err := readDoc(path)
	if err != nil {
		return false, err
	}
	cur, _, err := editableFromDoc(doc)
	if err != nil {
		return false, err
	}
	root := doc.Content[0]
	changed := false
	str := func(old, val string, keys ...string) error {
		if old == val {
			return nil
		}
		changed = true
		if val == "" {
			deletePath(root, keys...)
			return nil
		}
		return setPath(root, scalar(val), keys...)
	}
	list := func(old, val []string, keys ...string) error {
		if slices.Equal(old, val) {
			return nil
		}
		changed = true
		if len(val) == 0 {
			deletePath(root, keys...)
			return nil
		}
		return setPath(root, seqNode(val), keys...)
	}
	steps := []func() error{
		func() error {
			if slices.Equal(cur.GitHubBotUsernames, next.GitHubBotUsernames) {
				return nil
			}
			changed = true
			if len(next.GitHubBotUsernames) == 0 && !cur.HasGitHubBlock {
				deletePath(root, "github", "bot_usernames")
				return nil
			}
			n := seqNode(next.GitHubBotUsernames)
			if len(next.GitHubBotUsernames) == 0 {
				n.Style = yaml.FlowStyle
			}
			return setPath(root, n, "github", "bot_usernames")
		},
		func() error { return list(cur.JiraBotUsernames, next.JiraBotUsernames, "jira", "bot_usernames") },
		func() error {
			if maps.Equal(cur.JiraCustomFields, next.JiraCustomFields) {
				return nil
			}
			changed = true
			if len(next.JiraCustomFields) == 0 {
				deletePath(root, "jira", "custom_fields")
				return nil
			}
			return setPath(root, mapNode(next.JiraCustomFields), "jira", "custom_fields")
		},
		func() error { return str(cur.WorktreesBase, next.WorktreesBase, "worktrees_base") },
		func() error { return str(cur.Editor, next.Editor, "editor") },
		func() error { return list(cur.JiraProjects, next.JiraProjects, "jira", "projects") },
		func() error { return list(cur.JiraAliasHosts, next.JiraAliasHosts, "jira", "alias_hosts") },
		func() error { return list(cur.AllowedHosts, next.AllowedHosts, "ui", "allowed_hosts") },
		func() error { return str(cur.TLSCertFile, next.TLSCertFile, "ui", "tls", "cert_file") },
		func() error { return str(cur.TLSKeyFile, next.TLSKeyFile, "ui", "tls", "key_file") },
		func() error {
			if cur.HTTPSPort == next.HTTPSPort {
				return nil
			}
			changed = true
			if next.HTTPSPort == 0 || next.HTTPSPort == DefaultHTTPSPort {
				deletePath(root, "ui", "https_port")
				return nil
			}
			return setPath(root, intNode(next.HTTPSPort), "ui", "https_port")
		},
		func() error {
			if cur.CmuxFeaturesDisabled == next.CmuxFeaturesDisabled {
				return nil
			}
			changed = true
			if !next.CmuxFeaturesDisabled {
				deletePath(root, "ui", "cmux_features_disabled")
				return nil
			}
			return setPath(root, boolNode(true), "ui", "cmux_features_disabled")
		},
		func() error {
			if cur.CmuxUITabDisabled == next.CmuxUITabDisabled {
				return nil
			}
			changed = true
			if !next.CmuxUITabDisabled {
				deletePath(root, "ui", "cmux_ui_tab_disabled")
				return nil
			}
			return setPath(root, boolNode(true), "ui", "cmux_ui_tab_disabled")
		},
		func() error {
			if cur.PortScanDisabled == next.PortScanDisabled {
				return nil
			}
			changed = true
			if !next.PortScanDisabled {
				deletePath(root, "ui", "port_scan_disabled")
				return nil
			}
			return setPath(root, boolNode(true), "ui", "port_scan_disabled")
		},
		func() error {
			if cur.RemoteAccessDisabled == next.RemoteAccessDisabled {
				return nil
			}
			changed = true
			if !next.RemoteAccessDisabled {
				deletePath(root, "ui", "remote_access_disabled")
				return nil
			}
			return setPath(root, boolNode(true), "ui", "remote_access_disabled")
		},
		func() error {
			if cur.NotificationsDisabled == next.NotificationsDisabled {
				return nil
			}
			changed = true
			if !next.NotificationsDisabled {
				deletePath(root, "notifications", "disabled")
				return nil
			}
			return setPath(root, boolNode(true), "notifications", "disabled")
		},
		func() error {
			if cur.NotifyCommandEnabled == next.NotifyCommandEnabled {
				return nil
			}
			changed = true
			if !next.NotifyCommandEnabled {
				deletePath(root, "notifications", "command_enabled")
				return nil
			}
			return setPath(root, boolNode(true), "notifications", "command_enabled")
		},
		func() error {
			val := next.NotifyCommand
			if val == DefaultNotifyCommand {
				val = ""
			}
			old := cur.NotifyCommand
			if old == DefaultNotifyCommand {
				old = ""
			}
			return str(old, val, "notifications", "command")
		},
		func() error {
			if cur.BackgroundFetch == next.BackgroundFetch {
				return nil
			}
			changed = true
			if next.BackgroundFetch {
				deletePath(root, "git", "background_fetch")
				return nil
			}
			return setPath(root, boolNode(false), "git", "background_fetch")
		},
		func() error {
			val := next.FetchInterval
			if val == DefaultFetchInterval {
				val = ""
			}
			old := cur.FetchInterval
			if old == DefaultFetchInterval {
				old = ""
			}
			return str(old, val, "git", "fetch_interval")
		},
	}
	for _, svc := range Services {
		svc := svc
		steps = append(steps, func() error {
			if cur.WatcherEnabled(svc) == next.WatcherEnabled(svc) {
				return nil
			}
			changed = true
			if next.WatcherEnabled(svc) {
				deletePath(root, "watchers", svc)
				return nil
			}
			return setPath(root, boolNode(false), "watchers", svc)
		})
	}
	for _, step := range steps {
		if err := step(); err != nil {
			return false, err
		}
	}
	if !changed {
		return false, nil
	}
	return true, writeDoc(path, doc)
}

// SetPassword writes ui.password. The password is never readable through
// Editable.
func SetPassword(path, password string) error {
	doc, err := readDoc(path)
	if err != nil {
		return err
	}
	if err := setPath(doc.Content[0], scalar(password), "ui", "password"); err != nil {
		return err
	}
	return writeDoc(path, doc)
}

// mapNode is a string mapping with keys sorted, so writes are stable.
func mapNode(m map[string]string) *yaml.Node {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	n := &yaml.Node{Kind: yaml.MappingNode}
	for _, k := range keys {
		n.Content = append(n.Content, scalar(k), scalar(m[k]))
	}
	return n
}
