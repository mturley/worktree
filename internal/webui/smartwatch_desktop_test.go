package webui

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mturley/worktree/internal/cmux"
	wdb "github.com/mturley/worktree/internal/db"
	"github.com/mturley/worktree/internal/registry"
	"github.com/mturley/worktree/internal/resources"
	"github.com/mturley/worktree/internal/testgit"
)

func swPost(h http.HandlerFunc, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h(rec, httptest.NewRequest("POST", "/", strings.NewReader(body)))
	return rec
}

func TestSwOpenDesktop(t *testing.T) {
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

	var mu sync.Mutex
	var opened []string
	srv := &Server{DB: conn, Port: 8475, openURL: func(u string) error {
		mu.Lock()
		defer mu.Unlock()
		opened = append(opened, u)
		return nil
	}}
	rec := swPost(srv.handleSmartwatchOpenDesktop, `{"kind":"event","id":"e1"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	want := "http://127.0.0.1:8475" + swFullUILink("event", []string{wtPath}, swResourceKey("pr", "o/r#1"), "e1", 0)
	if len(opened) != 1 || opened[0] != want {
		t.Fatalf("opened %v, want [%s]", opened, want)
	}
	if !strings.Contains(rec.Body.String(), `"opened":true`) || !strings.Contains(rec.Body.String(), `"api_version":1`) {
		t.Errorf("body = %s", rec.Body)
	}
}

func TestSwOpenDesktopUnknown404(t *testing.T) {
	t.Parallel()
	conn, err := wdb.OpenAt(filepath.Join(t.TempDir(), "w.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	srv := &Server{DB: conn, Port: 8475, openURL: func(string) error {
		t.Error("opened an unknown item")
		return nil
	}}
	if rec := swPost(srv.handleSmartwatchOpenDesktop, `{"kind":"event","id":"nope"}`); rec.Code != http.StatusNotFound {
		t.Errorf("unknown: status %d", rec.Code)
	}
	if rec := swPost(srv.handleSmartwatchOpenDesktop, `{"kind":"x","id":"1"}`); rec.Code != http.StatusBadRequest {
		t.Errorf("bad kind: status %d", rec.Code)
	}
}

func TestSwCmuxSwitchOff409(t *testing.T) {
	t.Parallel()
	srv := &Server{
		cmuxAvailable: func() bool { return false },
		cmuxList: func() ([]cmux.Workspace, error) {
			t.Error("cmuxList called while cmux is off")
			return nil, nil
		},
	}
	if rec := swPost(srv.handleSmartwatchCmuxSwitch, `{"kind":"event","id":"e1"}`); rec.Code != http.StatusConflict {
		t.Errorf("status %d: %s", rec.Code, rec.Body)
	}
}

func TestSwCmuxSwitchNoMatch404(t *testing.T) {
	t.Parallel()
	conn, err := wdb.OpenAt(filepath.Join(t.TempDir(), "w.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	wtPath := testgit.Worktree(t)
	registry.Register(conn, registry.Entry{Path: wtPath, Repo: "odh", RepoRoot: "/r", Branch: "b1", CreatedAt: "2026-08-13T00:00:00Z"})
	resources.Add(conn, wtPath, resources.Resource{Type: "pr", ID: "o/r#1", URL: "u1"})
	srv := &Server{
		DB:            conn,
		cmuxAvailable: func() bool { return true },
		cmuxList: func() ([]cmux.Workspace, error) {
			return []cmux.Workspace{{Ref: "workspace:1", CurrentDirectory: t.TempDir()}}, nil
		},
	}
	if rec := swPost(srv.handleSmartwatchCmuxSwitch, `{"kind":"resource","id":"pr:o/r#1"}`); rec.Code != http.StatusNotFound {
		t.Errorf("status %d: %s", rec.Code, rec.Body)
	}
}
