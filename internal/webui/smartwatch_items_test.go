package webui

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/mturley/worktree/internal/cmux"
	wdb "github.com/mturley/worktree/internal/db"
	"github.com/mturley/worktree/internal/registry"
	"github.com/mturley/worktree/internal/resources"
	"github.com/mturley/worktree/internal/testgit"
)

func TestJSEncodeURIComponent(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"/a b/c":    "%2Fa%20b%2Fc",
		"pr:o/r#3":  "pr%3Ao%2Fr%233",
		"é&=":       "%C3%A9%26%3D",
		"-_.!~*'()": "-_.!~*'()",
	} {
		if got := jsEncodeURIComponent(in); got != want {
			t.Errorf("jsEncodeURIComponent(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSwFullUILink(t *testing.T) {
	t.Parallel()
	one := []string{"/w/a"}
	cases := []struct {
		name, kind string
		paths      []string
		key, ev    string
		task       int64
		want       string
	}{
		{"task", "task", one, "", "", 7, "/worktree/%2Fw%2Fa?task=7"},
		{"event", "event", one, "pr:o/r#3", "e1", 0, "/worktree/%2Fw%2Fa?resource=pr%3Ao%2Fr%233&event=e1"},
		{"event no paths", "event", nil, "pr:o/r#3", "e1", 0, "/?event=e1"},
		{"resource", "resource", one, "pr:o/r#3", "", 0, "/worktree/%2Fw%2Fa?resource=pr%3Ao%2Fr%233"},
		{"resource no paths", "resource", nil, "pr:o/r#3", "", 0, "/"},
	}
	for _, c := range cases {
		if got := swFullUILink(c.kind, c.paths, c.key, c.ev, c.task); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

func TestSwResolve(t *testing.T) {
	t.Parallel()
	conn, err := wdb.OpenAt(filepath.Join(t.TempDir(), "w.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	wtPath := testgit.Worktree(t)
	registry.Register(conn, registry.Entry{Path: wtPath, Repo: "odh", RepoRoot: "/r", Branch: "b1", CreatedAt: "2026-08-13T00:00:00Z"})
	resources.Add(conn, wtPath, resources.Resource{Type: "pr", ID: "o/r#1", URL: "u1"})
	insertEvent(t, conn, "e1", time.Now().UTC().Format(time.RFC3339), "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	srv := &Server{DB: conn}
	base := "/worktree/" + jsEncodeURIComponent(wtPath)

	paths, link, err := srv.swResolve(swItem{Kind: "event", ID: "e1"})
	if err != nil || len(paths) != 1 || paths[0] != wtPath {
		t.Fatalf("event: paths=%v err=%v", paths, err)
	}
	if want := base + "?resource=pr%3Ao%252Fr%25231&event=e1"; link != want {
		t.Errorf("event link = %q, want %q", link, want)
	}

	paths, link, err = srv.swResolve(swItem{Kind: "resource", ID: "pr:o/r#1"})
	if err != nil || len(paths) != 1 || paths[0] != wtPath {
		t.Fatalf("resource: paths=%v err=%v", paths, err)
	}
	if want := base + "?resource=pr%3Ao%252Fr%25231"; link != want {
		t.Errorf("resource link = %q, want %q", link, want)
	}

	if _, _, err := srv.swResolve(swItem{Kind: "event", ID: "nope"}); !errors.Is(err, errSwItemNotFound) {
		t.Errorf("unknown event err = %v", err)
	}
	if _, _, err := srv.swResolve(swItem{Kind: "resource", ID: "pr:o/r#99"}); !errors.Is(err, errSwItemNotFound) {
		t.Errorf("unknown resource err = %v", err)
	}
	if _, _, err := srv.swResolve(swItem{Kind: "resource", ID: "nocolon"}); !errors.Is(err, errSwBadItem) {
		t.Errorf("bad resource id err = %v", err)
	}
	if _, _, err := srv.swResolve(swItem{Kind: "x", ID: "1"}); !errors.Is(err, errSwBadItem) {
		t.Errorf("bad kind err = %v", err)
	}
	if _, _, err := srv.swResolve(swItem{Kind: "task", ID: "abc"}); !errors.Is(err, errSwBadItem) {
		t.Errorf("bad task id err = %v", err)
	}
	if _, _, err := srv.swResolve(swItem{Kind: "task", ID: "12345"}); !errors.Is(err, errSwItemNotFound) {
		t.Errorf("unknown task err = %v", err)
	}
}

func TestSwCmuxMatcherOff(t *testing.T) {
	t.Parallel()
	srv := &Server{
		cmuxAvailable: func() bool { return false },
		cmuxList: func() ([]cmux.Workspace, error) {
			t.Error("cmuxList called while cmux is off")
			return nil, nil
		},
	}
	if _, ok := srv.swCmuxMatcher()([]string{"/w/a"}); ok {
		t.Error("matcher answered true with cmux off")
	}
}

func TestSwCmuxMatcherMatches(t *testing.T) {
	t.Parallel()
	wt := t.TempDir()
	other := t.TempDir()
	calls := 0
	srv := &Server{
		cmuxAvailable: func() bool { return true },
		cmuxList: func() ([]cmux.Workspace, error) {
			calls++
			return []cmux.Workspace{{Ref: "workspace:1", CurrentDirectory: wt}}, nil
		},
	}
	m := srv.swCmuxMatcher()
	ws, ok := m([]string{other, wt})
	if !ok || ws.Ref != "workspace:1" {
		t.Fatalf("got %+v, %v", ws, ok)
	}
	if _, ok := m([]string{other}); ok {
		t.Error("unmatched path answered true")
	}
	if calls != 1 {
		t.Errorf("listed %d times, want 1", calls)
	}
}
