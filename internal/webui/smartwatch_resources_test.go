package webui

import (
	"database/sql"
	"testing"

	"github.com/mturley/worktree/internal/registry"
	"github.com/mturley/worktree/internal/resources"
)

// swAddResource follows a resource from the fixture's only worktree.
func swAddResource(t *testing.T, conn *sql.DB, typ, id string) {
	t.Helper()
	es, err := registry.List(conn)
	if err != nil || len(es) != 1 {
		t.Fatalf("worktrees %v %v", es, err)
	}
	if err := resources.Add(conn, es[0].Path, resources.Resource{Type: typ, ID: id, URL: "u"}); err != nil {
		t.Fatal(err)
	}
}

func TestSwResourcesNewestFirst(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "e1", "2000-01-01T00:00:00Z", "github", "pr_comment", "one", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "e2", "2000-01-02T00:00:00Z", "github", "pr_comment", "two", "pr", "o/r#2", "u2")
	// Add the Jira issue last so only its missing events place it last.
	swAddResource(t, conn, "jira", "ABC-1")
	out, err := srv.SmartwatchResources()
	if err != nil {
		t.Fatal(err)
	}
	if out.APIVersion != smartwatchAPIVersion || len(out.Rows) != 3 {
		t.Fatalf("got %+v", out)
	}
	want := []string{"pr:o/r#2", "pr:o/r#1", "jira:ABC-1"}
	for i, id := range want {
		if out.Rows[i].ID != id {
			t.Fatalf("row %d = %q, want %q (%+v)", i, out.Rows[i].ID, id, out.Rows)
		}
	}
	if out.Rows[0].Kind != "P" || out.Rows[2].Kind != "J" || out.Rows[2].TS != 0 || out.Rows[0].TS <= out.Rows[1].TS {
		t.Errorf("rows %+v", out.Rows)
	}
	if out.Rows[0].Sub != "b1" {
		t.Errorf("sub %q", out.Rows[0].Sub)
	}
}

func TestSwResourcesUnread(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "old", "2000-01-01T00:00:00Z", "github", "pr_comment", "old", "pr", "o/r#1", "u1")
	insertEvent(t, conn, "new", swFuture(1), "github", "pr_comment", "new", "pr", "o/r#2", "u2")
	out, err := srv.SmartwatchResources()
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range out.Rows {
		if want := r.ID == "pr:o/r#2"; r.Unread != want {
			t.Errorf("row %s unread=%v, want %v", r.ID, r.Unread, want)
		}
	}
}

func TestSwResourcesID(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	swAddResource(t, conn, "slack", "C123:1700000000.000100")
	out, err := srv.SmartwatchResources()
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, r := range out.Rows {
		if r.Kind != "S" {
			continue
		}
		found = true
		if r.Sub != "thread · b1" {
			t.Errorf("sub %q", r.Sub)
		}
		paths, _, err := srv.swResolve(swItem{Kind: "resource", ID: r.ID})
		if err != nil || len(paths) != 1 {
			t.Fatalf("resolve %q: %v %v", r.ID, paths, err)
		}
	}
	if !found {
		t.Fatalf("no slack row: %+v", out.Rows)
	}
}
