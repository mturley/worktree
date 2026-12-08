package webui

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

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
	// Subtasks are the task's own, in stored order, as many as fit swBodyMax
	// runes of text; SubtasksMore counts the ones left out.
	Subtasks     []swSubtask `json:"subtasks"`
	SubtasksMore int         `json:"subtasks_more"`
}

// swSubtask is one subtask as the watch lists it.
type swSubtask struct {
	Text    string `json:"text"`
	Checked bool   `json:"checked"`
}

// swSubtaskLines caps how many subtasks the body lists, so many short ones
// cannot push the counts and links past the phone's body cap.
const swSubtaskLines = 12

// swSubtasks cuts each subtask's text to swTitleMax and the list to
// swSubtaskLines and so the text stays within swBodyMax runes in all; more is
// how many were left out.
func swSubtasks(in []taskSubtaskDTO) (out []swSubtask, more int) {
	out = []swSubtask{}
	used := 0
	for i, st := range in {
		text := swText(st.Text, swTitleMax)
		used += utf8.RuneCountInString(text)
		if used > swBodyMax || i >= swSubtaskLines {
			return out, len(in) - i
		}
		out = append(out, swSubtask{Text: text, Checked: st.Checked})
	}
	return out, 0
}

// swTaskRow builds a task's row: "priority · due <date>" as the subtitle,
// empty parts (a "none" priority included) left out. State and priority also
// travel as their own fields for the watch's checkbox and flags.
func swTaskRow(d taskDTO, match func([]string) (cmux.Workspace, bool)) swRow {
	var parts []string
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
		ID:       strconv.FormatInt(d.ID, 10),
		Kind:     "T",
		Title:    swText(d.Ref+" "+d.Title, swTitleMax),
		Sub:      swText(strings.Join(kept, " · "), swSubMax),
		State:    d.State,
		Priority: d.Priority,
		TS:       swUnix(d.UpdatedAt),
		Unread:   d.UnreadCount > 0,
		Cmux:     sw,
	}
}

// swListedTasks is the tasks the watch's Tasks screen lists for a view, in
// master order. Mark all read from that screen covers these only.
func (s *Server) swListedTasks(v swTaskView) ([]tasks.Task, error) {
	return tasks.List(s.DB, tasks.Filter{
		Scope:            tasks.Scope{Kind: tasks.ScopeAll},
		IncludeCompleted: v.ShowCompleted,
		IncludeArchived:  v.IncludeArchived,
	})
}

// SmartwatchTasks is the body of GET /api/smartwatch/tasks: the tasks the view
// lists, unpaged, each group behind a heading row (none for a single unheaded
// group). Read-only.
func (s *Server) SmartwatchTasks(v swTaskView) (swList, error) {
	out := swList{APIVersion: smartwatchAPIVersion, Rows: []swRow{}}
	ts, err := s.swListedTasks(v)
	if err != nil {
		return out, err
	}
	ur := s.newTaskUnreadReader(s.newUnreadIndex())
	match := s.swCmuxMatcher()
	for _, g := range swTaskGroups(ts, v) {
		if g.Heading != "" {
			out.Rows = append(out.Rows, swRow{Kind: "H", Title: g.Heading})
		}
		for _, t := range g.Tasks {
			d := newTaskDTO(t)
			ur.fill(&d, t)
			out.Rows = append(out.Rows, swTaskRow(d, match))
		}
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
	subtasks, more := swSubtasks(d.Subtasks)
	return swTaskDetail{
		APIVersion:    smartwatchAPIVersion,
		swRow:         swTaskRow(d.taskDTO, s.swCmuxMatcher()),
		Description:   swBody(d.Description, swBodyMax),
		SubtasksDone:  d.SubtasksDone,
		SubtasksTotal: d.SubtasksTotal,
		OpenBlockers:  len(d.OpenBlockers),
		Links:         links,
		UnreadCount:   d.UnreadCount,
		Subtasks:      subtasks,
		SubtasksMore:  more,
	}, nil
}

func (s *Server) handleSmartwatchTasks(w http.ResponseWriter, r *http.Request) {
	v, err := swParseTaskView(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	out, err := s.SmartwatchTasks(v)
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
