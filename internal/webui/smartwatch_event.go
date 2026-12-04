package webui

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

var errSwEventNotFound = errors.New("event not found")

type swEventResource struct {
	Type  string `json:"type"`
	ID    string `json:"id"`
	Title string `json:"title"`
}

// swEventDetail is one event as the watch's detail window shows it.
type swEventDetail struct {
	APIVersion int `json:"api_version"`
	swRow
	Body      string          `json:"body"`
	Author    string          `json:"author"`
	TypeLabel string          `json:"type_label"`
	Resource  swEventResource `json:"resource"`
}

// SmartwatchEvent is GET /api/smartwatch/event?id=. Task events are not
// served: the watch opens them as their task, through the row's task_id.
func (s *Server) SmartwatchEvent(id string) (swEventDetail, error) {
	if id == "" || strings.HasPrefix(id, "task:") {
		return swEventDetail{}, errSwEventNotFound
	}
	ev, err := s.EventByID(id)
	if err != nil {
		return swEventDetail{}, err
	}
	if ev == nil {
		return swEventDetail{}, errSwEventNotFound
	}
	row := swEventRow(*ev)
	_, row.Cmux = s.swCmuxMatcher()(ev.WorktreePaths)
	title := ev.ResourceTitle
	if title == "" {
		title = ev.ResourceID
	}
	return swEventDetail{
		APIVersion: smartwatchAPIVersion,
		swRow:      row,
		Body:       swBody(ev.Body, swBodyMax),
		Author:     ev.Author,
		TypeLabel:  ev.TypeLabel,
		Resource:   swEventResource{Type: ev.ResourceType, ID: ev.ResourceID, Title: swText(title, swTitleMax)},
	}, nil
}

func (s *Server) handleSmartwatchEvent(w http.ResponseWriter, r *http.Request) {
	d, err := s.SmartwatchEvent(r.URL.Query().Get("id"))
	switch {
	case errors.Is(err, errSwEventNotFound):
		writeError(w, http.StatusNotFound, "event not found")
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not read the event")
	default:
		writeJSON(w, http.StatusOK, d)
	}
}

func (s *Server) handleSmartwatchEventRead(w http.ResponseWriter, r *http.Request) {
	s.swEventMark(w, r, false)
}

func (s *Server) handleSmartwatchEventUnread(w http.ResponseWriter, r *http.Request) {
	s.swEventMark(w, r, true)
}

// swEventMark is POST /api/smartwatch/event-read and /event-unread, body
// {id, ts}. Errors map as the browser routes' do.
func (s *Server) swEventMark(w http.ResponseWriter, r *http.Request, wantUnread bool) {
	var req struct {
		ID string `json:"id"`
		TS string `json:"ts"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil || req.ID == "" {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	mark, info := s.MarkEventRead, swUndoInfo{Summary: "Marked read", Action: "Mark unread again", Question: "Mark this unread again?", Total: 1}
	if wantUnread {
		mark, info = s.MarkEventUnread, swUndoInfo{Summary: "Marked unread", Action: "Mark read again", Question: "Mark this read again?", Total: 1}
	}
	ch, err := mark(req.ID, req.TS)
	if err != nil {
		code, msg := eventMarkStatus(err)
		if code == http.StatusInternalServerError {
			msg = "could not mark the event"
		}
		writeError(w, code, msg)
		return
	}
	out := map[string]any{"api_version": smartwatchAPIVersion, "unread": wantUnread}
	if ch.Changed {
		sess, _ := currentSession(r)
		// The undo's preview shows the event itself; without it the undo
		// still works, it just lists nothing.
		if d, err := s.SmartwatchEvent(req.ID); err == nil {
			info.Rows = []swRow{d.swRow}
		}
		out["undo"] = s.swUndos().put(sess.Handle, info, func() error {
			_, err := s.RestoreEventRead(ch.ID, ch.TS, ch.Previous)
			return err
		})
	}
	writeJSON(w, http.StatusOK, out)
}
