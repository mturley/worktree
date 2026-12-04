package webui

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	wdb "github.com/mturley/worktree/internal/db"
	"github.com/mturley/worktree/internal/uisession"
	"github.com/mturley/worktree/internal/unread"
)

func noRestore() error { return nil }

func TestSwUndoTakeOnce(t *testing.T) {
	t.Parallel()
	st := &swUndoStore{}
	u := st.put("a", swUndoInfo{Summary: "Marked read"}, noRestore)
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
	ok := st.put("a", swUndoInfo{Summary: "x"}, noRestore)
	late := st.put("a", swUndoInfo{Summary: "y"}, noRestore)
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
	st.put("a", swUndoInfo{Summary: "x"}, noRestore)
	now = now.Add(time.Minute)
	st.put("a", swUndoInfo{Summary: "y"}, noRestore)
	if n := len(st.entries); n != 1 {
		t.Fatalf("entries = %d, want 1", n)
	}
}

func TestSwUndoIsPerSession(t *testing.T) {
	t.Parallel()
	st := &swUndoStore{}
	u := st.put("a", swUndoInfo{Summary: "x"}, noRestore)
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
	u := srv.swUndos().put("", swUndoInfo{Summary: "Marked read"}, func() error {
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
	u := srv.swUndos().put("", swUndoInfo{Summary: "Marked read"}, func() error {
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

// swWatchFixture is the activity fixture behind a real login, so requests
// carry a watch session's token.
func swWatchFixture(t *testing.T) (*Server, *sql.DB, http.Handler) {
	t.Helper()
	srv, conn := swActivityFixture(t)
	srv.Security = &Security{Password: testPassword, Sessions: &uisession.Store{DB: conn}}
	return srv, conn, srv.Handler()
}

func swWatchCall(h http.Handler, token, method, path, body string) *httptest.ResponseRecorder {
	return serve(h, watchRequest(method, path, body, token))
}

type swUndoPreviewForTest struct {
	APIVersion int     `json:"api_version"`
	Question   string  `json:"question"`
	Total      int     `json:"total"`
	Rows       []swRow `json:"rows"`
	More       int     `json:"more"`
}

func swUndoPreviewGet(t *testing.T, h http.Handler, token, id string) swUndoPreviewForTest {
	t.Helper()
	rec := swWatchCall(h, token, "GET", "/api/smartwatch/undo/preview?id="+id, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("undo preview: status %d %s", rec.Code, rec.Body)
	}
	var out swUndoPreviewForTest
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestSwUndoPreviewAfterMarkAll(t *testing.T) {
	t.Parallel()
	srv, conn, h := swWatchFixture(t)
	for i, id := range []string{"e1", "e2", "e3"} {
		insertEvent(t, conn, id, swFuture(i+1), "github", "pr_comment", id, "pr", "o/r#1", "u1")
	}
	w := smartwatchLogin(t, h, "Pebble")
	rec := swWatchCall(h, w.Token, "POST", "/api/smartwatch/mark-all/preview", `{"kind":"activity"}`)
	var p swPreview
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil || p.Total != 3 {
		t.Fatalf("preview %d %s", rec.Code, rec.Body)
	}
	rec = swWatchCall(h, w.Token, "POST", "/api/smartwatch/mark-all", `{"token":"`+p.Token+`"}`)
	var res swMarkResult
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil || res.Undo == nil {
		t.Fatalf("mark-all %d %s", rec.Code, rec.Body)
	}
	if res.Undo.Action != "Mark 3 unread again" || res.Undo.Summary != "Marked 3 read" {
		t.Fatalf("undo = %+v", res.Undo)
	}
	got := swUndoPreviewGet(t, h, w.Token, res.Undo.ID)
	if got.APIVersion != 1 || got.Question != "Mark these 3 unread again?" || got.Total != 3 || len(got.Rows) != 3 || got.More != 0 {
		t.Fatalf("preview = %+v", got)
	}
	// Peeking consumed nothing.
	rec = swWatchCall(h, w.Token, "POST", "/api/smartwatch/undo", `{"id":"`+res.Undo.ID+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("undo after peek: %d %s", rec.Code, rec.Body)
	}
	if got := swUnreadIDs(t, srv); len(got) != 3 {
		t.Fatalf("unread after undo = %v", got)
	}
}

func TestSwUndoPreviewAfterEventMark(t *testing.T) {
	t.Parallel()
	_, conn, h := swWatchFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	w := smartwatchLogin(t, h, "Pebble")
	mark := func(route string) swUndo {
		rec := swWatchCall(h, w.Token, "POST", "/api/smartwatch/"+route, `{"id":"e1","ts":"`+swFuture(1)+`"}`)
		var out swMarkResponseForTest
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || out.Undo == nil {
			t.Fatalf("%s: %d %s", route, rec.Code, rec.Body)
		}
		return *out.Undo
	}
	u := mark("event-read")
	if u.Action != "Mark unread again" {
		t.Fatalf("action %q", u.Action)
	}
	got := swUndoPreviewGet(t, h, w.Token, u.ID)
	if got.Question != "Mark this unread again?" || got.Total != 1 || len(got.Rows) != 1 || got.Rows[0].ID != "e1" || got.More != 0 {
		t.Fatalf("preview = %+v", got)
	}
	u = mark("event-unread")
	if u.Action != "Mark read again" {
		t.Fatalf("action %q", u.Action)
	}
	got = swUndoPreviewGet(t, h, w.Token, u.ID)
	if got.Question != "Mark this read again?" || len(got.Rows) != 1 || got.Rows[0].ID != "e1" {
		t.Fatalf("preview = %+v", got)
	}
}

func TestSwUndoPreviewRefusals(t *testing.T) {
	t.Parallel()
	srv, _, h := swWatchFixture(t)
	now := time.Now()
	srv.swUndos().now = func() time.Time { return now }
	a := smartwatchLogin(t, h, "A")
	b := smartwatchLogin(t, h, "B")
	put := func() string {
		return srv.swUndos().put(a.Handle, swUndoInfo{Summary: "s", Question: "q?", Total: 1, Rows: []swRow{{ID: "x"}}}, noRestore).ID
	}
	gone := func(token, query string) {
		t.Helper()
		rec := swWatchCall(h, token, "GET", "/api/smartwatch/undo/preview"+query, "")
		if rec.Code != http.StatusGone || strings.Contains(rec.Body.String(), `"rows"`) {
			t.Fatalf("%s: status %d %s", query, rec.Code, rec.Body)
		}
	}
	id := put()
	gone(b.Token, "?id="+id) // another session's
	gone(a.Token, "?id=nope")
	if rec := swWatchCall(h, a.Token, "GET", "/api/smartwatch/undo/preview", ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("no id: %d", rec.Code)
	}
	if rec := swWatchCall(h, a.Token, "POST", "/api/smartwatch/undo", `{"id":"`+id+`"}`); rec.Code != http.StatusOK {
		t.Fatalf("undo: %d", rec.Code)
	}
	gone(a.Token, "?id="+id) // used
	id = put()
	now = now.Add(swUndoKeep + time.Second)
	gone(a.Token, "?id="+id) // expired
}

func swMarkAllUndoFor(t *testing.T, h http.Handler, token string) swUndo {
	t.Helper()
	rec := swWatchCall(h, token, "POST", "/api/smartwatch/mark-all/preview", `{"kind":"activity"}`)
	var p swPreview
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	rec = swWatchCall(h, token, "POST", "/api/smartwatch/mark-all", `{"token":"`+p.Token+`"}`)
	var res swMarkResult
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil || res.Undo == nil {
		t.Fatalf("mark-all %d %s", rec.Code, rec.Body)
	}
	return *res.Undo
}

func TestSwUndoPreviewMarkAllOneEvent(t *testing.T) {
	t.Parallel()
	_, conn, h := swWatchFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	w := smartwatchLogin(t, h, "Pebble")
	u := swMarkAllUndoFor(t, h, w.Token)
	got := swUndoPreviewGet(t, h, w.Token, u.ID)
	if u.Action != "Mark 1 unread again" || got.Question != "Mark this unread again?" || got.Total != 1 || len(got.Rows) != 1 {
		t.Fatalf("undo %+v preview %+v", u, got)
	}
}

func TestSwUndoPreviewMarkAllMore(t *testing.T) {
	t.Parallel()
	_, conn, h := swWatchFixture(t)
	for i := 1; i <= 23; i++ {
		insertEvent(t, conn, fmt.Sprintf("e%d", i), swFuture(i), "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	}
	w := smartwatchLogin(t, h, "Pebble")
	u := swMarkAllUndoFor(t, h, w.Token)
	got := swUndoPreviewGet(t, h, w.Token, u.ID)
	if got.Total != 23 || len(got.Rows) != 20 || got.More != 3 || got.Question != "Mark these 23 unread again?" {
		t.Fatalf("preview total %d rows %d more %d %q", got.Total, len(got.Rows), got.More, got.Question)
	}
}
