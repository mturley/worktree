package webui

import (
	"fmt"
	"net/http"

	"github.com/mturley/worktree/internal/tasks"
)

// swTypeGroup is one source's activity type filters on the watch. The watch
// never hardcodes them: the server owns the list, and sends back only item
// keys ("pr.comments"), which swEventTypes expands.
type swTypeGroup struct {
	Source string       `json:"source"`
	Label  string       `json:"label"`
	Items  []swTypeItem `json:"items"`
}

type swTypeItem struct {
	Key   string   `json:"key"`
	Label string   `json:"label"`
	Types []string `json:"types"`
}

// swTypeFilters is the Go twin of EVENT_CATEGORIES in
// ui/src/lib/eventTypeFilter.ts (Slack has no categories).
// TestSwTypeFiltersMatchTheWebUI fails when they drift apart.
var swTypeFilters = []swTypeGroup{
	{Source: "pr", Label: "GitHub", Items: []swTypeItem{
		{Key: "pr.comments", Label: "Comments", Types: []string{"pr_comment", "pr_review_comment"}},
		{Key: "pr.reviews", Label: "Reviews", Types: []string{"pr_review_requested", "pr_approved"}},
		{Key: "pr.commits", Label: "Commits", Types: []string{"pr_new_commits", "pr_needs_rebase"}},
		{Key: "pr.ci", Label: "CI", Types: []string{"ci_*"}},
		{Key: "pr.state", Label: "Merged / closed", Types: []string{"pr_merged", "pr_closed", "pr_reopened"}},
		{Key: "pr.edits", Label: "Edits", Types: []string{"pr_description_changed"}},
	}},
	{Source: "jira", Label: "Jira", Items: []swTypeItem{
		{Key: "jira.comments", Label: "Comments", Types: []string{"jira_comment"}},
		{Key: "jira.status", Label: "Status", Types: []string{"jira_status_change"}},
		{Key: "jira.assigned", Label: "Assignee", Types: []string{"jira_assigned"}},
		{Key: "jira.edits", Label: "Edits", Types: []string{"jira_description_changed", "jira_labels_changed"}},
	}},
	{Source: "task", Label: "Tasks", Items: []swTypeItem{
		{Key: "task.progress", Label: "Progress", Types: []string{"task_work_logged", "task_state_changed", "subtask_checked", "subtask_unchecked"}},
		{Key: "task.blockers", Label: "Blockers", Types: []string{"task_blocker_resolved", "task_blocker_unresolved"}},
		{Key: "task.lifecycle", Label: "Created / deleted", Types: []string{"task_created", "task_deleted"}},
	}},
}

// swEventTypes is the union of the keys' event types, in key order, for
// TimelineQuery.EventTypes. An unknown key is an error.
func swEventTypes(keys []string) ([]string, error) {
	var out []string
	seen := map[string]bool{}
	for _, k := range keys {
		found := false
		for _, g := range swTypeFilters {
			for _, it := range g.Items {
				if it.Key != k {
					continue
				}
				found = true
				for _, t := range it.Types {
					if !seen[t] {
						seen[t] = true
						out = append(out, t)
					}
				}
			}
		}
		if !found {
			return nil, fmt.Errorf("unknown type filter %q", k)
		}
	}
	return out, nil
}

type swCount struct {
	Unread int `json:"unread"`
}

type swTaskCounts struct {
	Open   int `json:"open"`
	Unread int `json:"unread"`
}

type swResourceCounts struct {
	Count  int `json:"count"`
	Unread int `json:"unread"`
}

type swHome struct {
	APIVersion  int              `json:"api_version"`
	Activity    swCount          `json:"activity"`
	Tasks       swTaskCounts     `json:"tasks"`
	Resources   swResourceCounts `json:"resources"`
	Cmux        bool             `json:"cmux"`
	TypeFilters []swTypeGroup    `json:"type_filters"`
}

// SmartwatchHome is the body of GET /api/smartwatch/home: the counts on the
// watch's home screen and the activity type filters. Read-only.
func (s *Server) SmartwatchHome() (swHome, error) {
	home := swHome{APIVersion: smartwatchAPIVersion, Cmux: s.cmuxEnabled(), TypeFilters: swTypeFilters}
	unread, err := s.AppUnread()
	if err != nil {
		return home, err
	}
	home.Activity.Unread = unread.Count

	ts, err := tasks.List(s.DB, tasks.Filter{Scope: tasks.Scope{Kind: tasks.ScopeAll}})
	if err != nil {
		return home, err
	}
	ur := s.newTaskUnreadReader(s.newUnreadIndex())
	for _, t := range ts {
		if t.State == tasks.StateDone {
			continue
		}
		d := newTaskDTO(t)
		ur.fill(&d, t)
		home.Tasks.Open++
		home.Tasks.Unread += d.UnreadCount
	}

	rs, err := s.AllResources()
	if err != nil {
		return home, err
	}
	home.Resources.Count = len(rs)
	for _, r := range rs {
		if r.UnreadCount > 0 {
			home.Resources.Unread++
		}
	}
	return home, nil
}

func (s *Server) handleSmartwatchHome(w http.ResponseWriter, r *http.Request) {
	home, err := s.SmartwatchHome()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read home counts")
		return
	}
	writeJSON(w, http.StatusOK, home)
}
