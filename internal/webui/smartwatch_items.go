package webui

import (
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/mturley/worktree/internal/cmux"
	"github.com/mturley/worktree/internal/tasks"
)

// The watch sends only an item's kind and id; this file resolves the item's
// worktree paths, its full-UI link and its cmux workspace on the server.

var (
	errSwItemNotFound = errors.New("no such item")
	errSwBadItem      = errors.New("bad item")
)

// swItem names one watch row. Kind is "event", "task" or "resource"; a
// resource ID is "<type>:<id>", split on the first colon (Slack ids contain
// colons).
type swItem struct{ Kind, ID string }

// swResolve returns the item's worktree paths in order and its full-UI link
// (path and query, no host).
func (s *Server) swResolve(it swItem) ([]string, string, error) {
	switch it.Kind {
	case "event":
		if rest, ok := strings.CutPrefix(it.ID, "task:"); ok {
			// A task event's id is "task:<task_events row id>": resolve its task.
			evID, err := strconv.ParseInt(rest, 10, 64)
			if err != nil || evID <= 0 {
				return nil, "", fmt.Errorf("%w: event id %q", errSwBadItem, it.ID)
			}
			var taskID int64
			err = s.DB.QueryRow(`SELECT task_id FROM task_events WHERE id = ?`, evID).Scan(&taskID)
			if errors.Is(err, sql.ErrNoRows) {
				return nil, "", errSwItemNotFound
			}
			if err != nil {
				return nil, "", err
			}
			return s.swResolveTask(strconv.FormatInt(taskID, 10))
		}
		if it.ID == "" {
			return nil, "", errSwBadItem
		}
		ev, err := s.EventByID(it.ID)
		if err != nil {
			return nil, "", err
		}
		if ev == nil {
			return nil, "", errSwItemNotFound
		}
		key := swResourceKey(ev.ResourceType, ev.ResourceID)
		return ev.WorktreePaths, swFullUILink("event", ev.WorktreePaths, key, ev.ID, 0), nil
	case "task":
		return s.swResolveTask(it.ID)
	case "resource":
		typ, id, ok := strings.Cut(it.ID, ":")
		if !ok || typ == "" || id == "" {
			return nil, "", errSwBadItem
		}
		all, err := s.AllResources()
		if err != nil {
			return nil, "", err
		}
		for _, r := range all {
			if r.Type != typ || r.ID != id {
				continue
			}
			paths := make([]string, 0, len(r.Worktrees))
			for _, w := range r.Worktrees {
				paths = append(paths, w.Path)
			}
			return paths, swFullUILink("resource", paths, swResourceKey(typ, id), "", 0), nil
		}
		return nil, "", errSwItemNotFound
	}
	return nil, "", fmt.Errorf("%w: kind %q", errSwBadItem, it.Kind)
}

func (s *Server) swResolveTask(rawID string) ([]string, string, error) {
	id, err := strconv.ParseInt(rawID, 10, 64)
	if err != nil || id <= 0 {
		return nil, "", fmt.Errorf("%w: task id %q", errSwBadItem, rawID)
	}
	t, err := tasks.Get(s.DB, id)
	if errors.Is(err, tasks.ErrNotFound) {
		return nil, "", errSwItemNotFound
	}
	if err != nil {
		return nil, "", err
	}
	paths := swTaskPaths(newTaskDTO(t))
	return paths, swFullUILink("task", paths, "", "", id), nil
}

// swTaskPaths is the Go twin of taskWorktreePaths (ui/src/lib/taskSections.ts):
// the non-archived worktree links, then the implicit worktrees, de-duplicated.
func swTaskPaths(dto taskDTO) []string {
	var paths []string
	seen := map[string]bool{}
	add := func(p string) {
		if p != "" && !seen[p] {
			seen[p] = true
			paths = append(paths, p)
		}
	}
	for _, l := range dto.Links {
		if l.Kind == "worktree" && !l.Archived {
			add(l.Worktree)
		}
	}
	for _, p := range dto.Implicit {
		add(p)
	}
	return paths
}

// swResourceKey is serializeResourceKey (ui/src/lib/resourceKey.ts):
// "<type>:<encoded id>".
func swResourceKey(typ, id string) string {
	return typ + ":" + jsEncodeURIComponent(id)
}

// swFullUILink is the Go twin of ui/src/lib/fullUiLink.ts. resourceKey is the
// serialized key (swResourceKey); it is encoded once more as a query value,
// as resourceParam does.
func swFullUILink(kind string, paths []string, resourceKey, eventID string, taskID int64) string {
	base := "/"
	if len(paths) > 0 {
		base = "/worktree/" + jsEncodeURIComponent(paths[0])
	}
	switch kind {
	case "task":
		return base + "?task=" + strconv.FormatInt(taskID, 10)
	case "event":
		ev := "event=" + jsEncodeURIComponent(eventID)
		if len(paths) == 0 {
			return "/?" + ev
		}
		return base + "?resource=" + jsEncodeURIComponent(resourceKey) + "&" + ev
	case "resource":
		if len(paths) == 0 {
			return "/"
		}
		return base + "?resource=" + jsEncodeURIComponent(resourceKey)
	}
	return "/"
}

// jsEncodeURIComponent escapes every byte except A-Z a-z 0-9 - _ . ! ~ * ' ( ),
// exactly as JavaScript's encodeURIComponent does.
func jsEncodeURIComponent(s string) string {
	const hex = "0123456789ABCDEF"
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || strings.IndexByte("-_.!~*'()", c) >= 0 {
			b.WriteByte(c)
			continue
		}
		b.WriteByte('%')
		b.WriteByte(hex[c>>4])
		b.WriteByte(hex[c&15])
	}
	return b.String()
}

// swCmuxMatcher lists cmux workspaces once and answers the first workspace
// matching the first path that has one. With cmux off or unlistable it always
// answers false.
func (s *Server) swCmuxMatcher() func(paths []string) (cmux.Workspace, bool) {
	none := func([]string) (cmux.Workspace, bool) { return cmux.Workspace{}, false }
	if !s.cmuxEnabled() {
		return none
	}
	workspaces, err := s.listCmuxWorkspaces()
	if err != nil {
		return none
	}
	return func(paths []string) (cmux.Workspace, bool) {
		hits := cmux.Match(workspaces, paths)
		for _, p := range paths {
			if len(hits[p]) > 0 {
				return hits[p][0], true
			}
		}
		return cmux.Workspace{}, false
	}
}
