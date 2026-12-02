package webui

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/mturley/worktree/internal/cmux"
	"github.com/mturley/worktree/internal/tasks"
)

// swTaskLinksMax is the most link labels a task's detail carries.
const swTaskLinksMax = 8

// swTaskDetail is one task as the watch's detail window shows it.
type swTaskDetail struct {
	APIVersion int `json:"api_version"`
	swRow
	Description   string   `json:"description"`
	SubtasksDone  int      `json:"subtasks_done"`
	SubtasksTotal int      `json:"subtasks_total"`
	OpenBlockers  int      `json:"open_blockers"`
	Links         []string `json:"links"`
	UnreadCount   int      `json:"unread_count"`
}

// swStateWord is the web UI's state label (TASK_STATE_LABEL), lower-cased.
func swStateWord(state string) string {
	switch state {
	case "not_started":
		return "not started"
	case "in_progress":
		return "in progress"
	}
	return state
}

// swTaskRow builds a task's row: "state · priority · due <date>" as the
// subtitle, empty parts (a "none" priority included) left out.
func swTaskRow(d taskDTO, match func([]string) (cmux.Workspace, bool)) swRow {
	parts := []string{swStateWord(d.State)}
	if d.Priority != "" && d.Priority != "none" {
		parts = append(parts, d.Priority)
	}
	if len(d.Due) >= 10 {
		parts = append(parts, "due "+d.Due[:10])
	}
	var kept []string
	for _, p := range parts {
		if p != "" {
			kept = append(kept, p)
		}
	}
	_, sw := match(swTaskPaths(d))
	return swRow{
		ID:     strconv.FormatInt(d.ID, 10),
		Kind:   "T",
		Title:  swText(d.Ref+" "+d.Title, swTitleMax),
		Sub:    swText(strings.Join(kept, " · "), swSubMax),
		TS:     swUnix(d.UpdatedAt),
		Unread: d.UnreadCount > 0,
		Cmux:   sw,
	}
}

// swListedTasks is the tasks the watch's Tasks screen lists: the open ones,
// in master order. Mark all read from that screen covers these only.
func (s *Server) swListedTasks() ([]tasks.Task, error) {
	return tasks.List(s.DB, tasks.Filter{Scope: tasks.Scope{Kind: tasks.ScopeAll}})
}

// SmartwatchTasks is the body of GET /api/smartwatch/tasks: the open tasks in
// master order, unpaged. Read-only.
func (s *Server) SmartwatchTasks() (swList, error) {
	out := swList{APIVersion: smartwatchAPIVersion, Rows: []swRow{}}
	ts, err := s.swListedTasks()
	if err != nil {
		return out, err
	}
	ur := s.newTaskUnreadReader(s.newUnreadIndex())
	match := s.swCmuxMatcher()
	for _, t := range ts {
		d := newTaskDTO(t)
		ur.fill(&d, t)
		out.Rows = append(out.Rows, swTaskRow(d, match))
	}
	return out, nil
}

// SmartwatchTask is GET /api/smartwatch/task?id=. A missing task is
// tasks.ErrNotFound.
func (s *Server) SmartwatchTask(id int64) (swTaskDetail, error) {
	d, err := s.taskDetail(id)
	if err != nil {
		return swTaskDetail{}, err
	}
	links := []string{}
	for _, l := range d.DetailLinks {
		if len(links) == swTaskLinksMax {
			break
		}
		label := l.Title
		if label == "" {
			label = l.ResourceID
		}
		if label = swText(label, swTitleMax); label != "" {
			links = append(links, label)
		}
	}
	return swTaskDetail{
		APIVersion:    smartwatchAPIVersion,
		swRow:         swTaskRow(d.taskDTO, s.swCmuxMatcher()),
		Description:   swBody(d.Description, swBodyMax),
		SubtasksDone:  d.SubtasksDone,
		SubtasksTotal: d.SubtasksTotal,
		OpenBlockers:  len(d.OpenBlockers),
		Links:         links,
		UnreadCount:   d.UnreadCount,
	}, nil
}

func (s *Server) handleSmartwatchTasks(w http.ResponseWriter, r *http.Request) {
	out, err := s.SmartwatchTasks()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read tasks")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleSmartwatchTask(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.URL.Query().Get("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid id")
		return
	}
	d, err := s.SmartwatchTask(id)
	switch {
	case errors.Is(err, tasks.ErrNotFound):
		writeError(w, http.StatusNotFound, "task not found")
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not read the task")
	default:
		writeJSON(w, http.StatusOK, d)
	}
}
