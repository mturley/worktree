package webui

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/mturley/worktree/internal/cmux"
	"github.com/mturley/worktree/internal/tasks"
)

func swTaskGet(t *testing.T, srv *Server, target string, out any) int {
	t.Helper()
	rec := serve(srv.Handler(), apiRequest("GET", target, ""))
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code
}

func TestSwTasksOpenOnly(t *testing.T) {
	t.Parallel()
	srv, _ := tasksServer(t)
	open, err := tasks.Create(srv.DB, webUser, tasks.NewTask{Title: "write docs"})
	if err != nil {
		t.Fatal(err)
	}
	done, err := tasks.Create(srv.DB, webUser, tasks.NewTask{Title: "finished"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.SetState(srv.DB, webUser, done.ID, tasks.StateDone); err != nil {
		t.Fatal(err)
	}
	var out swList
	if code := swTaskGet(t, srv, "/api/smartwatch/tasks", &out); code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	// Just the open task, no heading: the completed one is not listed.
	if len(out.Rows) != 1 || out.Next != "" || out.APIVersion != smartwatchAPIVersion {
		t.Fatalf("got %+v", out)
	}
	r := out.Rows[0]
	if r.Kind != "T" || !strings.HasPrefix(r.Title, "T") || !strings.HasSuffix(r.Title, "write docs") {
		t.Errorf("row %+v", r)
	}
	if r.ID != strconv.FormatInt(open.ID, 10) {
		t.Errorf("id %q, want %d", r.ID, open.ID)
	}
}

func TestSwTasksSub(t *testing.T) {
	t.Parallel()
	srv, _ := tasksServer(t)
	tk, err := tasks.Create(srv.DB, webUser, tasks.NewTask{Title: "ship", Priority: tasks.PriorityHigh, Due: "2026-12-24"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.SetState(srv.DB, webUser, tk.ID, tasks.StateInProgress); err != nil {
		t.Fatal(err)
	}
	out, err := srv.SmartwatchTasks(swTaskView{Sort: "priority"})
	if err != nil || len(out.Rows) != 1 {
		t.Fatalf("%v %+v", err, out)
	}
	sub := out.Rows[0].Sub
	for _, want := range []string{"high", "due 2026-12-24"} {
		if !strings.Contains(sub, want) {
			t.Errorf("sub %q lacks %q", sub, want)
		}
	}
	if strings.Contains(sub, "in progress") {
		t.Errorf("sub %q still carries the state word", sub)
	}
	if n := len([]rune(sub)); n > swSubMax {
		t.Errorf("sub is %d runes", n)
	}
}

func TestSwTaskDetail(t *testing.T) {
	t.Parallel()
	srv, wt := tasksServer(t)
	tk, err := tasks.Create(srv.DB, webUser, tasks.NewTask{Title: "plan", Description: "**bold** text"})
	if err != nil {
		t.Fatal(err)
	}
	a, err := tasks.AddSubtask(srv.DB, webUser, tk.ID, "one")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.AddSubtask(srv.DB, webUser, tk.ID, "two"); err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.SetSubtaskChecked(srv.DB, webUser, a.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.AddLink(srv.DB, webUser, tk.ID, tasks.LinkTarget{Kind: tasks.LinkWorktree, Worktree: wt}, false); err != nil {
		t.Fatal(err)
	}
	var d swTaskDetail
	if code := swTaskGet(t, srv, "/api/smartwatch/task?id="+strconv.FormatInt(tk.ID, 10), &d); code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if d.SubtasksDone != 1 || d.SubtasksTotal != 2 || d.Description != "bold text" || d.Kind != "T" {
		t.Errorf("got %+v", d)
	}
	if len(d.Links) != 1 || d.Links[0] != "b" {
		t.Errorf("links %v", d.Links)
	}
}

func TestSwTaskRoute404(t *testing.T) {
	t.Parallel()
	srv, _ := tasksServer(t)
	var d swTaskDetail
	if code := swTaskGet(t, srv, "/api/smartwatch/task?id=999", &d); code != http.StatusNotFound {
		t.Errorf("status %d, want 404", code)
	}
	if code := swTaskGet(t, srv, "/api/smartwatch/task?id=x", &d); code != http.StatusBadRequest {
		t.Errorf("status %d, want 400", code)
	}
}

func TestSmartwatchTaskRowStateAndPriority(t *testing.T) {
	t.Parallel()
	noMatch := func([]string) (cmux.Workspace, bool) { return cmux.Workspace{}, false }
	row := swTaskRow(taskDTO{ID: 1, Ref: "T1", Title: "ship", State: "in_progress", Priority: "high", Due: "2026-12-09T00:00:00Z"}, noMatch)
	if row.State != "in_progress" || row.Priority != "high" || row.Sub != "high · due 2026-12-09" {
		t.Errorf("row %+v", row)
	}
	row = swTaskRow(taskDTO{ID: 2, Ref: "T2", Title: "idle", State: "not_started", Priority: "none"}, noMatch)
	if row.Sub != "" || row.Priority != "none" || row.State != "not_started" {
		t.Errorf("row %+v", row)
	}
	b, err := json.Marshal(swRow{ID: "x", Kind: "A"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), `"state"`) || strings.Contains(string(b), `"priority"`) {
		t.Errorf("activity row json %s carries task fields", b)
	}
}

func TestSmartwatchTaskSubtasks(t *testing.T) {
	t.Parallel()
	srv, _ := tasksServer(t)
	tk, err := tasks.Create(srv.DB, webUser, tasks.NewTask{Title: "plan"})
	if err != nil {
		t.Fatal(err)
	}
	a, _ := tasks.AddSubtask(srv.DB, webUser, tk.ID, "a")
	tasks.AddSubtask(srv.DB, webUser, tk.ID, "b")
	if _, err := tasks.SetSubtaskChecked(srv.DB, webUser, a.ID, true); err != nil {
		t.Fatal(err)
	}
	var d swTaskDetail
	if code := swTaskGet(t, srv, "/api/smartwatch/task?id="+strconv.FormatInt(tk.ID, 10), &d); code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if len(d.Subtasks) != 2 || d.Subtasks[0] != (swSubtask{"a", true}) || d.Subtasks[1] != (swSubtask{"b", false}) || d.SubtasksMore != 0 {
		t.Fatalf("got %+v more %d", d.Subtasks, d.SubtasksMore)
	}

	long, err := tasks.Create(srv.DB, webUser, tasks.NewTask{Title: "long"})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 40; i++ {
		if _, err := tasks.AddSubtask(srv.DB, webUser, long.ID, strings.Repeat("x", 80)); err != nil {
			t.Fatal(err)
		}
	}
	d = swTaskDetail{}
	swTaskGet(t, srv, "/api/smartwatch/task?id="+strconv.FormatInt(long.ID, 10), &d)
	total := 0
	for _, st := range d.Subtasks {
		total += utf8.RuneCountInString(st.Text)
		if utf8.RuneCountInString(st.Text) > swTitleMax {
			t.Errorf("subtask text %d runes", utf8.RuneCountInString(st.Text))
		}
	}
	if total > swBodyMax || len(d.Subtasks) == 0 || d.SubtasksMore != 40-len(d.Subtasks) || d.SubtasksMore == 0 {
		t.Fatalf("total %d, shown %d, more %d", total, len(d.Subtasks), d.SubtasksMore)
	}
}

// Many short subtasks are cut by line count, not only by text length.
func TestSwSubtasksLineCap(t *testing.T) {
	t.Parallel()
	in := make([]taskSubtaskDTO, 50)
	for i := range in {
		in[i] = taskSubtaskDTO{Text: "a"}
	}
	out, more := swSubtasks(in)
	if len(out) != swSubtaskLines || more != 50-swSubtaskLines {
		t.Fatalf("shown %d, more %d", len(out), more)
	}
}
