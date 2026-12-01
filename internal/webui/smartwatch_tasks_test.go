package webui

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"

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
	out, err := srv.SmartwatchTasks()
	if err != nil || len(out.Rows) != 1 {
		t.Fatalf("%v %+v", err, out)
	}
	sub := out.Rows[0].Sub
	for _, want := range []string{"in progress", "high", "due 2026-12-24"} {
		if !strings.Contains(sub, want) {
			t.Errorf("sub %q lacks %q", sub, want)
		}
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
