package webui

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/mturley/worktree/internal/registry"
	"github.com/mturley/worktree/internal/resources"
	"github.com/mturley/worktree/internal/tasks"
	"github.com/mturley/worktree/internal/testgit"
	"github.com/mturley/worktree/internal/unread"
)

func swPreviewPost(t *testing.T, srv *Server, body string) (int, swPreview) {
	t.Helper()
	rec := serve(srv.Handler(), apiRequest("POST", "/api/smartwatch/mark-all/preview", body))
	var out swPreview
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code, out
}

func swConfirmPost(t *testing.T, srv *Server, token string) (int, swMarkResult) {
	t.Helper()
	rec := serve(srv.Handler(), apiRequest("POST", "/api/smartwatch/mark-all", `{"token":"`+token+`"}`))
	var out swMarkResult
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code, out
}

// swUnreadIDs is the set of event ids the unfiltered global feed reads as
// unread.
func swUnreadIDs(t *testing.T, srv *Server) map[string]bool {
	t.Helper()
	evs, err := srv.Timeline(TimelineQuery{UnreadOnly: true, Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]bool{}
	for _, ev := range evs {
		out[ev.ID] = true
	}
	return out
}

func TestSwMarkAllPreviewLists(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	wt := testgit.Worktree(t)
	registry.Register(conn, registry.Entry{Path: wt, Repo: "odh", RepoRoot: "/r", Branch: "b2", CreatedAt: "2026-08-13T00:00:00Z"})
	if err := resources.Add(conn, wt, resources.Resource{Type: "jira", ID: "PROJ-1", URL: "uj"}); err != nil {
		t.Fatal(err)
	}
	insertEvent(t, conn, "g1", swFuture(1), "github", "pr_comment", "a", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "g2", swFuture(2), "github", "pr_comment", "b", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "g3", swFuture(3), "github", "pr_comment", "c", "pr", "o/r#2", "u2")
	insertEvent(t, conn, "j1", swFuture(4), "jira", "jira_comment", "d", "jira", "PROJ-1", "uj")
	code, p := swPreviewPost(t, srv, `{"kind":"activity"}`)
	if code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if p.APIVersion != smartwatchAPIVersion || p.Token == "" || p.Total != 4 || p.Summary != "3 GitHub · 1 Jira" ||
		len(p.Rows) != 4 || p.More != 0 || p.Kept != 0 || p.SlackKept != 0 {
		t.Fatalf("got %+v", p)
	}
	if p.Rows[0].ID != "j1" {
		t.Errorf("rows not newest first: %+v", p.Rows)
	}
}

func TestSwMarkAllRespectsHumansOnly(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "c1", swFuture(1), "github", "pr_comment", "human", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "ci", swFuture(2), "github", "ci_failed", "ci", "pr", "o/r#1", "u1")
	_, p := swPreviewPost(t, srv, `{"kind":"activity","humans_only":true}`)
	if p.Total != 1 || p.Kept != 1 || p.Rows[0].ID != "c1" {
		t.Fatalf("got %+v", p)
	}
	code, res := swConfirmPost(t, srv, p.Token)
	if code != http.StatusOK || res.Marked != 1 || res.Undo == nil {
		t.Fatalf("confirm %d %+v", code, res)
	}
	got := swUnreadIDs(t, srv)
	if got["c1"] || !got["ci"] {
		t.Fatalf("unread after = %v, want only ci", got)
	}
}

// A hidden event OLDER than what is listed rules out a cursor move, which
// would mark it read too.
func TestSwMarkAllKeepsOlderHiddenEvent(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "ci", swFuture(1), "github", "ci_failed", "ci", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "c1", swFuture(2), "github", "pr_comment", "human", "pr", "o/r#1", "u1")
	_, p := swPreviewPost(t, srv, `{"kind":"resource","type":"pr","id":"o/r#1","types":["pr.comments"]}`)
	if p.Total != 1 || p.Kept != 1 {
		t.Fatalf("got %+v", p)
	}
	if code, _ := swConfirmPost(t, srv, p.Token); code != http.StatusOK {
		t.Fatalf("confirm %d", code)
	}
	if got := swUnreadIDs(t, srv); got["c1"] || !got["ci"] {
		t.Fatalf("unread after = %v, want only ci", got)
	}
}

func TestSwMarkAllMovesCursorWhenNothingHidden(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "a", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "e2", swFuture(2), "github", "ci_failed", "b", "pr", "o/r#1", "u1")
	_, p := swPreviewPost(t, srv, `{"kind":"activity"}`)
	if code, res := swConfirmPost(t, srv, p.Token); code != http.StatusOK || res.Marked != 2 {
		t.Fatalf("confirm %d %+v", code, res)
	}
	var cursor string
	if err := conn.QueryRow(`SELECT last_read_ts FROM resource_read_cursor WHERE resource_type='pr' AND resource_id='o/r#1'`).Scan(&cursor); err != nil {
		t.Fatal(err)
	}
	if cursor != swFuture(2) {
		t.Fatalf("cursor = %q, want %q", cursor, swFuture(2))
	}
	var marks int
	if err := conn.QueryRow(`SELECT COUNT(*) FROM event_read`).Scan(&marks); err != nil {
		t.Fatal(err)
	}
	if marks != 0 {
		t.Errorf("%d per-event marks, want a cursor move only", marks)
	}
}

func TestSwMarkAllNewEventStaysUnread(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "a", "pr", "o/r#1", "u1")
	_, p := swPreviewPost(t, srv, `{"kind":"resource","type":"pr","id":"o/r#1"}`)
	if p.Total != 1 {
		t.Fatalf("got %+v", p)
	}
	insertEvent(t, conn, "e2", swFuture(2), "github", "pr_comment", "b", "pr", "o/r#1", "u1")
	if code, _ := swConfirmPost(t, srv, p.Token); code != http.StatusOK {
		t.Fatalf("confirm %d", code)
	}
	got := swUnreadIDs(t, srv)
	if got["e1"] || !got["e2"] {
		t.Fatalf("unread after = %v, want only e2", got)
	}
}

func TestSwMarkAllSkipsSlack(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "a", "pr", "o/r#1", "u1")
	wt := testgit.Worktree(t)
	registry.Register(conn, registry.Entry{Path: wt, Repo: "odh", RepoRoot: "/r", Branch: "b2", CreatedAt: "2026-08-13T00:00:00Z"})
	if err := resources.Add(conn, wt, resources.Resource{Type: "slack", ID: "C1/1.2", URL: "us"}); err != nil {
		t.Fatal(err)
	}
	insertSlackState(t, conn, "C1/1.2", "1.5")
	insertSlackEvent(t, conn, "s1", swFuture(2), "2.0", "C1/1.2")
	before := swUnreadIDs(t, srv)
	if !before["s1"] {
		t.Fatalf("fixture: slack event not unread: %v", before)
	}
	_, p := swPreviewPost(t, srv, `{"kind":"all"}`)
	if p.Total != 1 || p.SlackKept != 1 || p.Kept != 0 || p.Rows[0].ID != "e1" {
		t.Fatalf("got %+v", p)
	}
	if code, _ := swConfirmPost(t, srv, p.Token); code != http.StatusOK {
		t.Fatalf("confirm %d", code)
	}
	if got := swUnreadIDs(t, srv); !got["s1"] || got["e1"] {
		t.Fatalf("unread after = %v, want only s1", got)
	}
}

func TestSwMarkAllUndo(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "ci", swFuture(1), "github", "ci_failed", "b", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "c1", swFuture(2), "github", "pr_comment", "a", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "c2", swFuture(3), "github", "pr_comment", "c", "pr", "o/r#2", "u2")
	// humans only: o/r#1 takes a per-event mark (the hidden CI event is
	// older), o/r#2 a cursor move.
	_, p := swPreviewPost(t, srv, `{"kind":"activity","humans_only":true}`)
	if p.Total != 2 {
		t.Fatalf("got %+v", p)
	}
	_, res := swConfirmPost(t, srv, p.Token)
	if res.Undo == nil || res.Undo.Summary != "Marked 2 read" {
		t.Fatalf("got %+v", res)
	}
	if got := swUnreadIDs(t, srv); len(got) != 1 || !got["ci"] {
		t.Fatalf("after mark = %v", got)
	}
	rec := serve(srv.Handler(), apiRequest("POST", "/api/smartwatch/undo", `{"id":"`+res.Undo.ID+`"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("undo %d %s", rec.Code, rec.Body)
	}
	if got := swUnreadIDs(t, srv); len(got) != 3 {
		t.Fatalf("after undo = %v, want all three unread", got)
	}
}

func TestSwMarkAllTokenExpires(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	now := time.Now()
	srv.swPreviews().now = func() time.Time { return now }
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "a", "pr", "o/r#1", "u1")
	_, p := swPreviewPost(t, srv, `{"kind":"activity"}`)
	now = now.Add(121 * time.Second)
	if code, _ := swConfirmPost(t, srv, p.Token); code != http.StatusGone {
		t.Fatalf("confirm %d, want 410", code)
	}
	if code, _ := swConfirmPost(t, srv, "nope"); code != http.StatusGone {
		t.Fatalf("unknown token %d, want 410", code)
	}
	if got := swUnreadIDs(t, srv); !got["e1"] {
		t.Fatalf("e1 marked by an expired token")
	}
}

func TestSwMarkAllTaskScopes(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "a", "pr", "o/r#1", "u1")
	if code, _ := swPreviewPost(t, srv, `{"kind":"task"}`); code != http.StatusBadRequest {
		t.Errorf("task without id: %d", code)
	}
	if code, _ := swPreviewPost(t, srv, `{"kind":"resource","type":"pr"}`); code != http.StatusBadRequest {
		t.Errorf("resource without id: %d", code)
	}
	if code, _ := swPreviewPost(t, srv, `{"kind":"nope"}`); code != http.StatusBadRequest {
		t.Errorf("unknown kind: %d", code)
	}
	if code, _ := swPreviewPost(t, srv, `{"kind":"activity","types":["nope"]}`); code != http.StatusBadRequest {
		t.Errorf("unknown type: %d", code)
	}
	// No task events: a task scope lists nothing, and never a PR event.
	code, p := swPreviewPost(t, srv, `{"kind":"tasks"}`)
	if code != http.StatusOK || p.Total != 0 || p.Token != "" {
		t.Fatalf("tasks: %d %+v", code, p)
	}
}

func TestSwMarkAllOneTask(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	a, err := tasks.Create(conn, agentActor, tasks.NewTask{Title: "a"})
	if err != nil {
		t.Fatal(err)
	}
	b, err := tasks.Create(conn, agentActor, tasks.NewTask{Title: "b"})
	if err != nil {
		t.Fatal(err)
	}
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "x", "pr", "o/r#1", "u1")
	_, p := swPreviewPost(t, srv, `{"kind":"task","task_id":`+strconv.FormatInt(a.ID, 10)+`}`)
	if p.Total != 1 || p.Summary != "1 task" || p.Kept != 0 {
		t.Fatalf("got %+v", p)
	}
	aEvent := p.Rows[0].ID
	if code, _ := swConfirmPost(t, srv, p.Token); code != http.StatusOK {
		t.Fatalf("confirm %d", code)
	}
	var cursor string
	if err := conn.QueryRow(`SELECT last_read_ts FROM resource_read_cursor WHERE resource_type='task' AND resource_id=?`, strconv.FormatInt(a.ID, 10)).Scan(&cursor); err != nil {
		t.Fatalf("no cursor for task a: %v", err)
	}
	got := swUnreadIDs(t, srv)
	if got[aEvent] || !got["e1"] || len(got) != 2 {
		t.Fatalf("unread after = %v, want e1 and task %d's event", got, b.ID)
	}
	_, p = swPreviewPost(t, srv, `{"kind":"tasks"}`)
	if p.Total != 1 || p.Summary != "1 task" {
		t.Fatalf("tasks: %+v", p)
	}
}

// The Tasks screen lists open tasks only, so its mark all read leaves a
// completed task's unread events alone.
func TestSwMarkAllTasksSkipsCompleted(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	open, err := tasks.Create(conn, agentActor, tasks.NewTask{Title: "open"})
	if err != nil {
		t.Fatal(err)
	}
	done, err := tasks.Create(conn, agentActor, tasks.NewTask{Title: "done"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.SetState(conn, agentActor, done.ID, tasks.StateDone); err != nil {
		t.Fatal(err)
	}
	before := swUnreadIDs(t, srv)
	_, p := swPreviewPost(t, srv, `{"kind":"tasks"}`)
	if p.Total != 1 || p.Kept != 0 {
		t.Fatalf("got %+v (unread before: %v)", p, before)
	}
	if code, _ := swConfirmPost(t, srv, p.Token); code != http.StatusOK {
		t.Fatalf("confirm %d", code)
	}
	after := swUnreadIDs(t, srv)
	if after[p.Rows[0].ID] || len(after) != len(before)-1 {
		t.Fatalf("unread before %v, after %v; want only task %d's event marked", before, after, open.ID)
	}
}

// A mark all read's undo restores every entry it can: one cursor moved on
// since answers 409, and the other resource is rewound all the same.
func TestSwMarkAllUndoPartial(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "a", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "e2", swFuture(2), "github", "pr_comment", "b", "pr", "o/r#2", "u2")
	_, p := swPreviewPost(t, srv, `{"kind":"activity"}`)
	_, res := swConfirmPost(t, srv, p.Token)
	if res.Undo == nil || res.Marked != 2 {
		t.Fatalf("got %+v", res)
	}
	if _, err := unread.Mark(conn, "pr", "o/r#1", swFuture(5)); err != nil {
		t.Fatal(err)
	}
	rec := serve(srv.Handler(), apiRequest("POST", "/api/smartwatch/undo", `{"id":"`+res.Undo.ID+`"}`))
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "1 of 2") {
		t.Fatalf("undo %d %s, want 409 naming 1 of 2", rec.Code, rec.Body)
	}
	if got := swUnreadIDs(t, srv); got["e1"] || !got["e2"] {
		t.Fatalf("after undo = %v, want only e2 unread", got)
	}
}

// An event arriving in the same second as the newest listed one (ts ties at
// RFC 3339's second resolution) was never listed, so it stays unread.
func TestSwMarkAllSameSecondArrivalStaysUnread(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "a", "pr", "o/r#1", "u1")
	_, p := swPreviewPost(t, srv, `{"kind":"resource","type":"pr","id":"o/r#1"}`)
	if p.Total != 1 {
		t.Fatalf("got %+v", p)
	}
	insertEvent(t, conn, "e1b", swFuture(1), "github", "pr_comment", "b", "pr", "o/r#1", "u1")
	if code, res := swConfirmPost(t, srv, p.Token); code != http.StatusOK || res.Marked != 1 {
		t.Fatalf("confirm %d %+v", code, res)
	}
	if got := swUnreadIDs(t, srv); got["e1"] || !got["e1b"] {
		t.Fatalf("unread after = %v, want only e1b", got)
	}
}

func TestSmartwatchMarkAllTaskActivity(t *testing.T) {
	t.Parallel()
	srv, conn, tk := swTaskActivityFixture(t)
	other, err := tasks.Create(conn, agentActor, tasks.NewTask{Title: "other"})
	if err != nil {
		t.Fatal(err)
	}
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "x", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "e2", swFuture(2), "github", "pr_comment", "y", "pr", "o/r#2", "u2")
	if code, _ := swPreviewPost(t, srv, `{"kind":"task_activity"}`); code != http.StatusBadRequest {
		t.Errorf("without id: %d", code)
	}
	if code, _ := swPreviewPost(t, srv, `{"kind":"task_activity","task_id":9999}`); code != http.StatusNotFound {
		t.Errorf("unknown task: %d", code)
	}
	_, p := swPreviewPost(t, srv, `{"kind":"task_activity","task_id":`+strconv.FormatInt(tk.ID, 10)+`}`)
	if p.Total != 2 || p.Kept != 0 || p.Summary != "1 GitHub · 1 task" || p.Token == "" {
		t.Fatalf("got %+v", p)
	}
	code, res := swConfirmPost(t, srv, p.Token)
	if code != http.StatusOK || res.Marked != 2 || res.Undo == nil {
		t.Fatalf("confirm %d %+v", code, res)
	}
	got := swUnreadIDs(t, srv)
	if got["e1"] || !got["e2"] || len(got) != 2 {
		t.Fatalf("unread after = %v, want e2 and task %d's event", got, other.ID)
	}
}

func TestSmartwatchMarkAllTaskActivityTypes(t *testing.T) {
	t.Parallel()
	srv, conn, tk := swTaskActivityFixture(t)
	insertEvent(t, conn, "ci1", swFuture(1), "github", "ci_failed", "ci", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "c1", swFuture(2), "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	_, p := swPreviewPost(t, srv, `{"kind":"task_activity","types":["pr.ci"],"task_id":`+strconv.FormatInt(tk.ID, 10)+`}`)
	if p.Total != 1 || len(p.Rows) != 1 || p.Rows[0].ID != "ci1" || p.Kept < 1 {
		t.Fatalf("got %+v", p)
	}
}
