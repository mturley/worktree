package webui

import (
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	wdb "github.com/mturley/worktree/internal/db"
	"github.com/mturley/worktree/internal/unread"
)

func noRestore() error { return nil }

func TestSwUndoTakeOnce(t *testing.T) {
	t.Parallel()
	st := &swUndoStore{}
	u := st.put("a", "Marked read", noRestore)
	if u.ID == "" || u.Summary != "Marked read" || u.ExpiresIn != 10 {
		t.Fatalf("put = %+v", u)
	}
	fn, err := st.take("a", u.ID)
	if err != nil || fn == nil {
		t.Fatalf("take = %v, err %v", fn != nil, err)
	}
	if _, err := st.take("a", u.ID); !errors.Is(err, errSwUndoGone) {
		t.Fatalf("second take err = %v", err)
	}
}

func TestSwUndoExpires(t *testing.T) {
	t.Parallel()
	now := time.Unix(1000, 0)
	st := &swUndoStore{now: func() time.Time { return now }}
	ok := st.put("a", "x", noRestore)
	late := st.put("a", "y", noRestore)
	now = now.Add(29 * time.Second)
	if _, err := st.take("a", ok.ID); err != nil {
		t.Fatalf("take at +29s: %v", err)
	}
	now = now.Add(2 * time.Second)
	if _, err := st.take("a", late.ID); !errors.Is(err, errSwUndoGone) {
		t.Fatalf("take at +31s err = %v", err)
	}
}

func TestSwUndoSweepsOnPut(t *testing.T) {
	t.Parallel()
	now := time.Unix(1000, 0)
	st := &swUndoStore{now: func() time.Time { return now }}
	st.put("a", "x", noRestore)
	now = now.Add(time.Minute)
	st.put("a", "y", noRestore)
	if n := len(st.entries); n != 1 {
		t.Fatalf("entries = %d, want 1", n)
	}
}

func TestSwUndoIsPerSession(t *testing.T) {
	t.Parallel()
	st := &swUndoStore{}
	u := st.put("a", "x", noRestore)
	if _, err := st.take("b", u.ID); !errors.Is(err, errSwUndoGone) {
		t.Fatalf("err = %v", err)
	}
	if _, err := st.take("a", u.ID); err != nil {
		t.Fatalf("owner lost its entry: %v", err)
	}
}

func TestSwUndoRouteConflict(t *testing.T) {
	t.Parallel()
	conn, err := wdb.OpenAt(filepath.Join(t.TempDir(), "w.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	const t1, t2 = "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"
	ch, err := unread.Mark(conn, "pr", "o/r#1", t1)
	if err != nil {
		t.Fatal(err)
	}
	srv := &Server{DB: conn}
	u := srv.swUndos().put("", "Marked read", func() error {
		return unread.Restore(conn, "pr", "o/r#1", ch.Current, ch.Previous, ch.ClearedUnread...)
	})
	if _, err := unread.Mark(conn, "pr", "o/r#1", t2); err != nil {
		t.Fatal(err)
	}
	rec := serve(srv.Handler(), apiRequest("POST", "/api/smartwatch/undo", `{"id":"`+u.ID+`"}`))
	if rec.Code != http.StatusConflict {
		t.Fatalf("status %d %s", rec.Code, rec.Body)
	}
	var cur string
	if err := conn.QueryRow(`SELECT last_read_ts FROM resource_read_cursor WHERE resource_type='pr' AND resource_id='o/r#1'`).Scan(&cur); err != nil || cur != t2 {
		t.Fatalf("cursor = %q, %v; want %s", cur, err, t2)
	}
}

func TestSwUndoRouteUndoesAndIsGoneAfter(t *testing.T) {
	t.Parallel()
	conn, err := wdb.OpenAt(filepath.Join(t.TempDir(), "w.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	ch, err := unread.Mark(conn, "pr", "o/r#1", "2026-01-01T00:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	srv := &Server{DB: conn}
	u := srv.swUndos().put("", "Marked read", func() error {
		return unread.Restore(conn, "pr", "o/r#1", ch.Current, ch.Previous, ch.ClearedUnread...)
	})
	h := srv.Handler()
	body := `{"id":"` + u.ID + `"}`
	rec := serve(h, apiRequest("POST", "/api/smartwatch/undo", body))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"undone":true`) || !strings.Contains(rec.Body.String(), `"api_version":1`) {
		t.Fatalf("status %d %s", rec.Code, rec.Body)
	}
	rec = serve(h, apiRequest("POST", "/api/smartwatch/undo", body))
	if rec.Code != http.StatusGone {
		t.Fatalf("second: status %d", rec.Code)
	}
}
