package webui

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func swEventGet(t *testing.T, srv *Server, id string) (int, swEventDetail) {
	t.Helper()
	rec := serve(srv.Handler(), apiRequest("GET", "/api/smartwatch/event?id="+id, ""))
	var out swEventDetail
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code, out
}

func TestSwEventDetail(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "a comment", "pr", "o/r#1", "u1")
	body := "**bold** [link](http://x) " + strings.Repeat("x", 800)
	if _, err := conn.Exec(`UPDATE watcher_events SET body=?, author='ann' WHERE id='e1'`, body); err != nil {
		t.Fatal(err)
	}
	code, d := swEventGet(t, srv, "e1")
	if code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if d.APIVersion != smartwatchAPIVersion || d.ID != "e1" || d.Author != "ann" || d.Resource.Type != "pr" || d.Resource.ID != "o/r#1" {
		t.Fatalf("got %+v", d)
	}
	if strings.ContainsAny(d.Body, "*[]") || !strings.HasPrefix(d.Body, "bold link ") {
		t.Errorf("body not plain: %.30q", d.Body)
	}
	if n := len([]rune(d.Body)); n != swBodyMax {
		t.Errorf("body runes = %d, want %d", n, swBodyMax)
	}
}

func TestSwEventDetailTaskEvent404(t *testing.T) {
	t.Parallel()
	srv, _ := swActivityFixture(t)
	if code, _ := swEventGet(t, srv, "task:1"); code != http.StatusNotFound {
		t.Fatalf("task: status %d", code)
	}
	if code, _ := swEventGet(t, srv, "nope"); code != http.StatusNotFound {
		t.Fatalf("unknown: status %d", code)
	}
}

func swMark(t *testing.T, srv *Server, route, id, ts string) *swMarkResponseForTest {
	t.Helper()
	rec := serve(srv.Handler(), apiRequest("POST", "/api/smartwatch/"+route, `{"id":"`+id+`","ts":"`+ts+`"}`))
	out := &swMarkResponseForTest{code: rec.Code}
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

type swMarkResponseForTest struct {
	code       int
	APIVersion int     `json:"api_version"`
	Unread     bool    `json:"unread"`
	Undo       *swUndo `json:"undo"`
}

func TestSwEventReadAndUndo(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	ts := swFuture(1)
	insertEvent(t, conn, "e1", ts, "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	m := swMark(t, srv, "event-read", "e1", ts)
	if m.code != http.StatusOK || m.Unread || m.Undo == nil || m.Undo.ID == "" || m.APIVersion != 1 {
		t.Fatalf("got %+v", m)
	}
	out, err := srv.SmartwatchActivity(swActivityQuery{UnreadOnly: true})
	if err != nil || len(out.Rows) != 0 {
		t.Fatalf("still unread: %+v %v", out.Rows, err)
	}
	rec := serve(srv.Handler(), apiRequest("POST", "/api/smartwatch/undo", `{"id":"`+m.Undo.ID+`"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("undo: %d %s", rec.Code, rec.Body)
	}
	out, err = srv.SmartwatchActivity(swActivityQuery{UnreadOnly: true})
	if err != nil || len(out.Rows) != 1 || out.Rows[0].ID != "e1" {
		t.Fatalf("not unread again: %+v %v", out.Rows, err)
	}
	// And the other way: unread, then undo back to read.
	m = swMark(t, srv, "event-read", "e1", ts)
	m = swMark(t, srv, "event-unread", "e1", ts)
	if m.code != http.StatusOK || !m.Unread || m.Undo == nil {
		t.Fatalf("unread: %+v", m)
	}
}

func TestSwEventReadNoop(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "old", "2000-01-01T00:00:00Z", "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	m := swMark(t, srv, "event-read", "old", "2000-01-01T00:00:00Z")
	if m.code != http.StatusOK || m.Unread || m.Undo != nil {
		t.Fatalf("got %+v", m)
	}
}

func TestSwEventReadSlack400(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "s1", swFuture(1), "slack", "slack_message", "m", "slack", "C1/1.2", "")
	if m := swMark(t, srv, "event-read", "s1", ""); m.code != http.StatusBadRequest {
		t.Fatalf("status %d", m.code)
	}
}

func TestSwEventReadErrors(t *testing.T) {
	t.Parallel()
	srv, conn := swActivityFixture(t)
	insertEvent(t, conn, "e1", swFuture(1), "github", "pr_comment", "c", "pr", "o/r#1", "u1")
	if m := swMark(t, srv, "event-read", "missing", ""); m.code != http.StatusNotFound {
		t.Errorf("unknown: %d", m.code)
	}
	if m := swMark(t, srv, "event-read", "e1", "1999-01-01T00:00:00Z"); m.code != http.StatusConflict {
		t.Errorf("stale ts: %d", m.code)
	}
}
