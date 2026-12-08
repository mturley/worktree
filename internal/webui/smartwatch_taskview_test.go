package webui

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/mturley/worktree/internal/tasks"
)

func swIDs(gs []swTaskGroup) (heads []string, ids [][]int64) {
	for _, g := range gs {
		heads = append(heads, g.Heading)
		var l []int64
		for _, t := range g.Tasks {
			l = append(l, t.ID)
		}
		ids = append(ids, l)
	}
	return
}

func swEq(a, b []int64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func swTk(id int64, rank string, f func(*tasks.Task)) tasks.Task {
	t := tasks.Task{ID: id, Rank: rank, State: tasks.StateNotStarted, Priority: tasks.PriorityNone}
	if f != nil {
		f(&t)
	}
	return t
}

func TestSwTaskGroupsDefault(t *testing.T) {
	t.Parallel()
	ts := []tasks.Task{
		swTk(1, "a", nil),
		swTk(2, "b", func(t *tasks.Task) { t.State = tasks.StateInProgress; t.Starred = true }),
		swTk(3, "c", func(t *tasks.Task) { t.Starred = true; t.Priority = tasks.PriorityLow }),
		swTk(4, "d", func(t *tasks.Task) { t.Starred = true; t.Priority = tasks.PriorityHigh }),
		swTk(5, "e", func(t *tasks.Task) { t.Priority = tasks.PriorityHigh }),
		swTk(6, "f", func(t *tasks.Task) { t.State = tasks.StateInProgress; t.Priority = tasks.PriorityMedium }),
		swTk(7, "g", func(t *tasks.Task) { t.State = tasks.StateInProgress; t.Priority = tasks.PriorityHigh }),
	}
	heads, ids := swIDs(swTaskGroups(ts, swDefaultTaskView()))
	if len(heads) != 3 || heads[0] != "In progress" || heads[1] != "Starred" || heads[2] != "Other tasks" {
		t.Fatalf("heads %v", heads)
	}
	for i, want := range [][]int64{{7, 6, 2}, {4, 3}, {5, 1}} {
		if !swEq(ids[i], want) {
			t.Errorf("group %d: %v, want %v", i, ids[i], want)
		}
	}
	// An empty group is absent.
	heads, _ = swIDs(swTaskGroups(ts[:2], swDefaultTaskView()))
	if len(heads) != 2 || heads[0] != "In progress" || heads[1] != "Other tasks" {
		t.Errorf("heads %v", heads)
	}
	// A lone unpinned task: no pinned group is shown, so no heading.
	heads, _ = swIDs(swTaskGroups(ts[:1], swDefaultTaskView()))
	if len(heads) != 1 || heads[0] != "" {
		t.Errorf("heads %v", heads)
	}
}

func TestSwTaskGroupsNoPins(t *testing.T) {
	t.Parallel()
	ts := []tasks.Task{
		swTk(1, "a", func(t *tasks.Task) { t.State = tasks.StateInProgress }),
		swTk(2, "b", func(t *tasks.Task) { t.Starred = true }),
		swTk(3, "c", func(t *tasks.Task) { t.State = tasks.StateDone }),
	}
	v := swTaskView{Sort: "custom"}
	heads, ids := swIDs(swTaskGroups(ts, v))
	if len(heads) != 1 || heads[0] != "" || !swEq(ids[0], []int64{1, 2}) {
		t.Fatalf("%v %v", heads, ids)
	}
}

func TestSwTaskGroupsSorts(t *testing.T) {
	t.Parallel()
	ts := []tasks.Task{
		swTk(1, "a", func(t *tasks.Task) { t.Due = "2026-12-20"; t.UpdatedAt = "2026-01-01T00:00:00Z" }),
		swTk(2, "b", func(t *tasks.Task) {
			t.State = tasks.StateInProgress
			t.Priority = tasks.PriorityLow
			t.UpdatedAt = "2026-03-01T00:00:00Z"
		}),
		swTk(3, "c", func(t *tasks.Task) {
			t.Due = "2026-12-10"
			t.Priority = tasks.PriorityHigh
			t.UpdatedAt = "2026-02-01T00:00:00Z"
		}),
		swTk(4, "c", func(t *tasks.Task) { t.UpdatedAt = "2026-03-01T00:00:00Z" }),
		swTk(5, "0", nil),
	}
	cases := map[string][]int64{
		"priority": {3, 2, 5, 1, 4},
		"state":    {2, 5, 1, 3, 4},
		"due":      {3, 1, 5, 2, 4},
		"updated":  {2, 4, 3, 1, 5},
		"custom":   {5, 1, 2, 3, 4},
	}
	for sortName, want := range cases {
		v := swTaskView{Sort: sortName}
		_, ids := swIDs(swTaskGroups(ts, v))
		if len(ids) != 1 || !swEq(ids[0], want) {
			t.Errorf("%s: %v, want %v", sortName, ids, want)
		}
	}
}

func TestSwTaskGroupsCompleted(t *testing.T) {
	t.Parallel()
	ts := []tasks.Task{
		swTk(1, "a", nil),
		swTk(2, "b", func(t *tasks.Task) { t.State = tasks.StateDone; t.CompletedAt = "2026-01-01T00:00:00Z" }),
		swTk(3, "c", func(t *tasks.Task) { t.State = tasks.StateDone; t.CompletedAt = "2026-02-01T00:00:00Z" }),
		swTk(4, "d", func(t *tasks.Task) {
			t.State = tasks.StateDone
			t.Archived = true
			t.CompletedAt = "2026-03-01T00:00:00Z"
		}),
		swTk(5, "e", func(t *tasks.Task) { t.Archived = true }),
		swTk(6, "f", func(t *tasks.Task) { t.Starred = true }),
	}
	v := swDefaultTaskView()
	v.ShowCompleted = true
	heads, ids := swIDs(swTaskGroups(ts, v))
	if len(heads) != 3 || heads[2] != "Completed" || !swEq(ids[1], []int64{1, 5}) || !swEq(ids[2], []int64{3, 2}) {
		t.Fatalf("%v %v", heads, ids)
	}
	v.IncludeArchived = true
	_, ids = swIDs(swTaskGroups(ts, v))
	if !swEq(ids[2], []int64{4, 3, 2}) {
		t.Errorf("with archived: %v", ids)
	}
	v.ShowCompleted = false
	_, ids = swIDs(swTaskGroups(ts, v))
	if len(ids) != 2 || !swEq(ids[1], []int64{1, 5}) {
		t.Errorf("completed hidden: %v", ids)
	}
}

// With no pinned group shown there are no headings, even with Completed on:
// the rest comes first, then the completed tasks.
func TestSwTaskGroupsPinsOffCompleted(t *testing.T) {
	t.Parallel()
	ts := []tasks.Task{
		swTk(1, "a", nil),
		swTk(2, "b", func(t *tasks.Task) { t.State = tasks.StateDone; t.CompletedAt = "2026-01-01T00:00:00Z" }),
	}
	v := swTaskView{ShowCompleted: true, Sort: "custom"}
	heads, ids := swIDs(swTaskGroups(ts, v))
	if len(heads) != 2 || heads[0] != "" || heads[1] != "" || !swEq(ids[0], []int64{1}) || !swEq(ids[1], []int64{2}) {
		t.Fatalf("%v %v", heads, ids)
	}
}

func TestSwParseTaskView(t *testing.T) {
	t.Parallel()
	v, err := swParseTaskView(url.Values{})
	if err != nil || v != swDefaultTaskView() {
		t.Fatalf("%v %+v", err, v)
	}
	if _, err := swParseTaskView(url.Values{"sort": {"bogus"}}); err == nil {
		t.Error("bogus sort accepted")
	}
	v, err = swParseTaskView(url.Values{"pin_starred": {"0"}, "show_completed": {"true"}, "sort": {"due"}})
	if err != nil || v.PinStarred || !v.PinInProgress || !v.ShowCompleted || v.Sort != "due" {
		t.Errorf("%v %+v", err, v)
	}
	if _, err := swParseTaskView(url.Values{"pin_starred": {"maybe"}}); err == nil {
		t.Error("bad flag accepted")
	}
}

func TestSmartwatchTasksHeadings(t *testing.T) {
	t.Parallel()
	srv, _ := tasksServer(t)
	a, err := tasks.Create(srv.DB, webUser, tasks.NewTask{Title: "first"})
	if err != nil {
		t.Fatal(err)
	}
	b, err := tasks.Create(srv.DB, webUser, tasks.NewTask{Title: "second"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.SetState(srv.DB, webUser, b.ID, tasks.StateInProgress); err != nil {
		t.Fatal(err)
	}
	var out swList
	if code := swTaskGet(t, srv, "/api/smartwatch/tasks", &out); code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if len(out.Rows) != 4 {
		t.Fatalf("%+v", out.Rows)
	}
	if r := out.Rows[0]; r.Kind != "H" || r.Title != "In progress" || r.ID != "" {
		t.Errorf("row 0 %+v", r)
	}
	if out.Rows[1].ID != strconv.FormatInt(b.ID, 10) || out.Rows[1].Kind != "T" {
		t.Errorf("row 1 %+v", out.Rows[1])
	}
	if r := out.Rows[2]; r.Kind != "H" || r.Title != "Other tasks" {
		t.Errorf("row 2 %+v", r)
	}
	if out.Rows[3].ID != strconv.FormatInt(a.ID, 10) {
		t.Errorf("row 3 %+v", out.Rows[3])
	}
	// The wire form of a heading is just kind and title.
	rec := serve(srv.Handler(), apiRequest("GET", "/api/smartwatch/tasks", ""))
	if want := `{"kind":"H","title":"In progress"}`; !strings.Contains(rec.Body.String(), want) {
		t.Errorf("body lacks %s: %s", want, rec.Body.String())
	}
	if code := swTaskGet(t, srv, "/api/smartwatch/tasks?sort=bogus", &out); code != http.StatusBadRequest {
		t.Errorf("bogus sort: %d", code)
	}
}

// The tasks scope lists what its view lists: a completed task's unread
// events count only when the view shows completed tasks.
func TestSmartwatchMarkAllTasksScopeView(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	if _, err := tasks.Create(conn, agentActor, tasks.NewTask{Title: "open"}); err != nil {
		t.Fatal(err)
	}
	done, err := tasks.Create(conn, agentActor, tasks.NewTask{Title: "done"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.SetState(conn, agentActor, done.ID, tasks.StateDone); err != nil {
		t.Fatal(err)
	}
	_, def := swPreviewPost(t, srv, `{"kind":"tasks"}`)
	_, shown := swPreviewPost(t, srv, `{"kind":"tasks","view":{"pin_in_progress":true,"pin_starred":true,"show_completed":true,"sort":"priority"}}`)
	if shown.Total <= def.Total {
		t.Fatalf("default %d, with completed %d", def.Total, shown.Total)
	}
}
