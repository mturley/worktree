package webui

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	wdb "github.com/mturley/worktree/internal/db"
	"github.com/mturley/worktree/internal/registry"
	"github.com/mturley/worktree/internal/resources"
	"github.com/mturley/worktree/internal/tasks"
	"github.com/mturley/worktree/internal/testgit"
)

// swActivityFixture is a server with one worktree following PRs o/r#1 and
// o/r#2. Events dated after resources.Add's read cursor are unread.
func swActivityFixture(t *testing.T) (*Server, *sql.DB) {
	t.Helper()
	conn, err := wdb.OpenAt(filepath.Join(t.TempDir(), "w.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	wt := testgit.Worktree(t)
	registry.Register(conn, registry.Entry{Path: wt, Repo: "odh", RepoRoot: "/r", Branch: "b1", CreatedAt: "2026-08-13T00:00:00Z"})
	resources.Add(conn, wt, resources.Resource{Type: "pr", ID: "o/r#1", URL: "u1"})
	resources.Add(conn, wt, resources.Resource{Type: "pr", ID: "o/r#2", URL: "u2"})
	return &Server{DB: conn}, conn
}

func swFuture(i int) string {
	return time.Date(2099, 1, 1, 0, 0, i, 0, time.UTC).Format(time.RFC3339)
}

func TestSwActivityUnreadOnly(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "old", "2000-01-01T00:00:00Z", "github", "pr_comment", "old", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "one", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "e2", swFuture(2), "github", "pr_comment", "two", "pr", "o/r#1", "u1")
	out, err := srv.SmartwatchActivity(swActivityQuery{UnreadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if out.APIVersion != smartwatchAPIVersion || len(out.Rows) != 2 {
		t.Fatalf("got %+v", out)
	}
	if out.Rows[0].ID != "e2" || out.Rows[1].ID != "e1" {
		t.Fatalf("not newest first: %+v", out.Rows)
	}
	for _, r := range out.Rows {
		if !r.Unread {
			t.Errorf("row %s not unread", r.ID)
		}
	}
	if want := time.Date(2099, 1, 1, 0, 0, 2, 0, time.UTC).Unix(); out.Rows[0].TS != want {
		t.Errorf("ts = %d, want %d", out.Rows[0].TS, want)
	}
	if out.Next != "" {
		t.Errorf("next = %q", out.Next)
	}
}

func TestSwActivityHumansOnly(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "ci", swFuture(1), "github", "ci_failed", "ci", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "c", swFuture(2), "github", "pr_comment", "comment", "pr", "o/r#1", "u1")
	out, err := srv.SmartwatchActivity(swActivityQuery{HumansOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Rows) != 1 || out.Rows[0].ID != "c" {
		t.Fatalf("got %+v", out.Rows)
	}
}

func TestSwActivityTypes(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "ci", swFuture(1), "github", "ci_failed", "ci", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "c", swFuture(2), "github", "pr_comment", "comment", "pr", "o/r#1", "u1")
	out, err := srv.SmartwatchActivity(swActivityQuery{Types: []string{"pr.ci"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Rows) != 1 || out.Rows[0].ID != "ci" {
		t.Fatalf("got %+v", out.Rows)
	}
	if _, err := srv.SmartwatchActivity(swActivityQuery{Types: []string{"nope"}}); err == nil {
		t.Error("unknown type key accepted")
	}
}

func TestSwActivityPerResource(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "a1", swFuture(1), "github", "pr_comment", "one", "pr", "o/r#1", "u1")
	for i := 2; i <= 6; i++ {
		insertEvent(t, conn, fmt.Sprintf("b%d", i), swFuture(i), "github", "pr_comment", "two", "pr", "o/r#2", "u2")
	}
	out, err := srv.SmartwatchActivity(swActivityQuery{ResourceType: "pr", ResourceID: "o/r#1", Limit: 3})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Rows) != 1 || out.Rows[0].ID != "a1" {
		t.Fatalf("got %+v", out.Rows)
	}
	if out.Next != "" {
		t.Errorf("next = %q, want end", out.Next)
	}
}

func TestSwActivityPaging(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	for i := 1; i <= 25; i++ {
		insertEvent(t, conn, fmt.Sprintf("e%02d", i), swFuture(i), "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	}
	first, err := srv.SmartwatchActivity(swActivityQuery{Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Rows) != 20 || first.Next == "" {
		t.Fatalf("first page: %d rows, next %q", len(first.Rows), first.Next)
	}
	second, err := srv.SmartwatchActivity(swActivityQuery{Limit: 20, Before: first.Next})
	if err != nil {
		t.Fatal(err)
	}
	if len(second.Rows) != 5 || second.Next != "" {
		t.Fatalf("second page: %d rows, next %q", len(second.Rows), second.Next)
	}
}

func TestSwActivityEmptyRowsAreNotNull(t *testing.T) {
	t.Parallel()
	srv, _ := swActivityFixture(t)
	out, err := srv.SmartwatchActivity(swActivityQuery{})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(out)
	var m map[string]json.RawMessage
	json.Unmarshal(b, &m)
	if string(m["rows"]) != "[]" {
		t.Fatalf("rows = %s", m["rows"])
	}
}

func TestSwActivityRoute400s(t *testing.T) {
	t.Parallel()
	srv, _ := swActivityFixture(t)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	for _, q := range []string{"types=nope", "type=pr", "id=x"} {
		resp, err := http.Get(ts.URL + "/api/smartwatch/activity?" + q)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", q, resp.StatusCode)
		}
	}
	resp, err := http.Get(ts.URL + "/api/smartwatch/activity?" + url.Values{"limit": {"500"}}.Encode())
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Errorf("clamped limit: status %d", resp.StatusCode)
	}
}

// swTaskActivityFixture is a task linking o/r#1 with an unread PR event, a
// read one, and the task's own (unread) creation event.
func swTaskActivityFixture(t *testing.T) (*Server, *sql.DB, tasks.Task) {
	t.Helper()
	srv, conn := swActivityFixture(t)
	tk, err := tasks.Create(conn, agentActor, tasks.NewTask{Title: "t"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.AddLink(conn, agentActor, tk.ID, tasks.LinkTarget{Kind: tasks.LinkResource, ResourceType: "pr", ResourceID: "o/r#1"}, false); err != nil {
		t.Fatal(err)
	}
	return srv, conn, tk
}

func TestSmartwatchTaskActivity(t *testing.T) {
	t.Parallel()
	srv, conn, tk := swTaskActivityFixture(t)
	insertEvent(t, conn, "old", "2000-01-01T00:00:00Z", "github", "pr_comment", "old", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "one", "pr", "o/r#1", "u1")
	q := swActivityQuery{TaskID: tk.ID}
	out, err := srv.SmartwatchActivity(q)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]bool{}
	for _, r := range out.Rows {
		ids[r.ID] = true
	}
	if !ids["e1"] || !ids["old"] || len(out.Rows) < 3 || out.Rows[0].ID != "e1" {
		t.Fatalf("rows %+v", out.Rows)
	}
	for i := 1; i < len(out.Rows); i++ {
		if out.Rows[i].TS > out.Rows[i-1].TS {
			t.Errorf("not newest first: %+v", out.Rows)
		}
	}
	q.UnreadOnly = true
	out, _ = srv.SmartwatchActivity(q)
	for _, r := range out.Rows {
		if r.ID == "old" || !r.Unread {
			t.Errorf("unread_only kept %+v", r)
		}
	}
	if len(out.Rows) < 2 {
		t.Errorf("unread rows %+v", out.Rows)
	}

	id := strconv.FormatInt(tk.ID, 10)
	var l swList
	if code := swTaskGet(t, srv, "/api/smartwatch/activity?task_id="+id, &l); code != http.StatusOK || len(l.Rows) < 3 {
		t.Errorf("route: %d %+v", code, l)
	}
	if code := swTaskGet(t, srv, "/api/smartwatch/activity?task_id="+id+"&type=pr&id=o/r%231", &l); code != http.StatusBadRequest {
		t.Errorf("with resource: %d, want 400", code)
	}
	if code := swTaskGet(t, srv, "/api/smartwatch/activity?task_id=9999", &l); code != http.StatusNotFound {
		t.Errorf("unknown task: %d, want 404", code)
	}
}

// A request keeps reading pages until the filters keep a row: the unread row
// behind two read pages comes back at once, and the feed's end is next "".
func TestSmartwatchTaskActivityShortPage(t *testing.T) {
	t.Parallel()
	srv, conn, tk := swTaskActivityFixture(t)
	for i, id := range []string{"f1", "f2", "f3"} {
		insertEvent(t, conn, id, swFuture(i+1), "github", "pr_comment", id, "pr", "o/r#1", "u1")
	}
	for i, id := range []string{"f2", "f3"} {
		if _, err := srv.MarkEventRead(id, swFuture(i+2)); err != nil {
			t.Fatal(err)
		}
	}
	q := swActivityQuery{TaskID: tk.ID, UnreadOnly: true, Limit: 2}
	out, err := srv.SmartwatchActivity(q)
	if err != nil {
		t.Fatal(err)
	}
	// f1, then the task's own creation event, which fills the page.
	if len(out.Rows) != 2 || out.Rows[0].ID != "f1" {
		t.Fatalf("got %+v, next %q", out.Rows, out.Next)
	}
}

// When the scan cap is hit with no row kept, next says the feed goes on.
func TestSmartwatchTaskActivityScanCap(t *testing.T) {
	t.Parallel()
	srv, conn, tk := swTaskActivityFixture(t)
	for i := 0; i < swTaskScanMax+10; i++ {
		id := fmt.Sprintf("c%d", i)
		insertEvent(t, conn, id, swFuture(i+1), "github", "pr_comment", id, "pr", "o/r#1", "u1")
	}
	out, err := srv.SmartwatchActivity(swActivityQuery{TaskID: tk.ID, Types: []string{"pr.ci"}, Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Rows) != 0 || out.Next == "" {
		t.Fatalf("got %d rows, next %q", len(out.Rows), out.Next)
	}
}

func TestSmartwatchTaskActivityTypeFilterPrefix(t *testing.T) {
	t.Parallel()
	srv, conn, tk := swTaskActivityFixture(t)
	insertEvent(t, conn, "ci1", swFuture(1), "github", "ci_failed", "ci", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "c1", swFuture(2), "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	out, err := srv.SmartwatchActivity(swActivityQuery{TaskID: tk.ID, Types: []string{"pr.ci"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Rows) != 1 || out.Rows[0].ID != "ci1" {
		t.Fatalf("rows %+v", out.Rows)
	}
}

// A page cut at the limit never splits a run of events sharing a timestamp:
// across the pages every event appears exactly once.
func TestSmartwatchTaskActivitySameTimestampRun(t *testing.T) {
	t.Parallel()
	srv, conn, tk := swTaskActivityFixture(t)
	insertEvent(t, conn, "a1", swFuture(5), "github", "pr_comment", "a1", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "b2", swFuture(3), "github", "pr_comment", "b2", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "b3", swFuture(3), "github", "pr_comment", "b3", "pr", "o/r#1", "u1")
	q := swActivityQuery{TaskID: tk.ID, Limit: 2}
	seen := map[string]int{}
	for i := 0; i < 5; i++ {
		out, err := srv.SmartwatchActivity(q)
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range out.Rows {
			seen[r.ID]++
		}
		if out.Next == "" {
			break
		}
		q.Before = out.Next
	}
	for _, id := range []string{"a1", "b2", "b3"} {
		if seen[id] != 1 {
			t.Fatalf("%s seen %d times: %v", id, seen[id], seen)
		}
	}
}
