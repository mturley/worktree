package webui

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/mturley/watcher"
	"github.com/mturley/worktree/internal/tasks"
)

const (
	swDefaultLimit = 20
	swMaxLimit     = 50
)

type swActivityQuery struct {
	UnreadOnly, HumansOnly bool
	Types                  []string // type filter keys ("pr.ci"), see swTypeFilters
	ResourceType           string   // with ResourceID; both or neither
	ResourceID             string
	TaskID                 int64  // a task's activity feed; not with a resource
	Before                 string // the previous page's Next
	Limit                  int
}

// swList is a page of rows. Next is the cursor for the following page, ""
// at the end.
type swList struct {
	APIVersion int     `json:"api_version"`
	Rows       []swRow `json:"rows"`
	Next       string  `json:"next"`
}

// MarshalJSON writes a heading row (Kind "H") as just {kind, title}; every
// other row is marshalled as is.
func (l swList) MarshalJSON() ([]byte, error) {
	rows := make([]any, len(l.Rows))
	for i, r := range l.Rows {
		if r.Kind == "H" {
			rows[i] = struct {
				Kind  string `json:"kind"`
				Title string `json:"title"`
			}{r.Kind, r.Title}
		} else {
			rows[i] = r
		}
	}
	return json.Marshal(struct {
		APIVersion int    `json:"api_version"`
		Rows       []any  `json:"rows"`
		Next       string `json:"next"`
	}{l.APIVersion, rows, l.Next})
}

// SmartwatchActivity is the body of GET /api/smartwatch/activity: one page of
// the global timeline, or of one resource's events (which, as in the browser,
// include task events of tasks linking that resource). Read-only.
func (s *Server) SmartwatchActivity(q swActivityQuery) (swList, error) {
	out := swList{APIVersion: smartwatchAPIVersion, Rows: []swRow{}}
	if (q.ResourceType == "") != (q.ResourceID == "") {
		return out, errors.New("resource type and id must be supplied together")
	}
	if q.Limit <= 0 {
		q.Limit = swDefaultLimit
	}
	if q.Limit > swMaxLimit {
		q.Limit = swMaxLimit
	}
	if q.TaskID != 0 && q.ResourceType != "" {
		return out, errors.New("a task and a resource cannot be combined")
	}
	types, err := swEventTypes(q.Types)
	if err != nil {
		return out, err
	}
	var evs, rows []TimelineEvent
	if q.TaskID != 0 {
		// The web UI's task Activity feed under "Everything": the page is
		// read whole and filtered here, so a page the filters empty still
		// carries its cursor.
		evs, err = s.TaskActivity(q.TaskID, "all", "", "", q.Before, q.Limit)
		if err != nil {
			return out, err
		}
		keep := swTaskFeedFilter(q.UnreadOnly, q.HumansOnly, types)
		for _, ev := range evs {
			if keep(ev) {
				rows = append(rows, ev)
			}
		}
	} else {
		evs, err = s.Timeline(TimelineQuery{
			ResourceType: q.ResourceType,
			ResourceID:   q.ResourceID,
			UnreadOnly:   q.UnreadOnly,
			HumansOnly:   q.HumansOnly,
			EventTypes:   types,
			Before:       q.Before,
			Limit:        q.Limit,
		})
		if err != nil {
			return out, err
		}
		rows = evs
	}
	match := s.swCmuxMatcher()
	for _, ev := range rows {
		row := swEventRow(ev)
		_, row.Cmux = match(ev.WorktreePaths)
		out.Rows = append(out.Rows, row)
	}
	if len(evs) >= q.Limit {
		out.Next = evs[len(evs)-1].TS
	}
	return out, nil
}

// swTaskFeedFilter is the activity filters applied in Go to a task's feed:
// unread only, humans only, and the event types (none = any).
func swTaskFeedFilter(unreadOnly, humansOnly bool, types []string) func(TimelineEvent) bool {
	want := make(map[string]bool, len(types))
	for _, t := range types {
		want[t] = true
	}
	return func(ev TimelineEvent) bool {
		if unreadOnly && !ev.Unread {
			return false
		}
		if humansOnly {
			we := watcher.Event{Type: watcher.EventType(ev.Type)}
			if ev.AuthorType != "" {
				at := ev.AuthorType
				we.AuthorType = &at
			}
			if !humanEvent(we) {
				return false
			}
		}
		return len(want) == 0 || want[ev.Type]
	}
}

func (s *Server) handleSmartwatchActivity(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	q := swActivityQuery{
		UnreadOnly:   v.Get("unread_only") == "1",
		HumansOnly:   v.Get("humans_only") == "1",
		ResourceType: v.Get("type"),
		ResourceID:   v.Get("id"),
		Before:       v.Get("before"),
		Limit:        swDefaultLimit,
	}
	if t := v.Get("types"); t != "" {
		q.Types = strings.Split(t, ",")
	}
	if l := v.Get("limit"); l != "" {
		n, err := strconv.Atoi(l)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		q.Limit = n
	}
	if (q.ResourceType == "") != (q.ResourceID == "") {
		writeError(w, http.StatusBadRequest, "type and id must be supplied together")
		return
	}
	if t := v.Get("task_id"); t != "" {
		n, err := strconv.ParseInt(t, 10, 64)
		if err != nil || n <= 0 {
			writeError(w, http.StatusBadRequest, "invalid task_id")
			return
		}
		if q.ResourceType != "" {
			writeError(w, http.StatusBadRequest, "task_id cannot be combined with type and id")
			return
		}
		q.TaskID = n
	}
	if _, err := swEventTypes(q.Types); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	out, err := s.SmartwatchActivity(q)
	if errors.Is(err, tasks.ErrNotFound) {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read activity")
		return
	}
	writeJSON(w, http.StatusOK, out)
}
