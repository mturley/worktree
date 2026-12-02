package webui

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/mturley/worktree/internal/unread"
)

// What undoing a watch's mark needs is kept here, in memory, for swUndoKeep.
// The watch offers "undo" for swUndoOffer seconds; the server keeps the data
// longer so a slow phone link does not lose it. An entry belongs to the
// session that made it and is used once.
const (
	swUndoKeep  = 30 * time.Second
	swUndoOffer = 10
)

var errSwUndoGone = errors.New("nothing to undo")

// swUndo is what a mark route hands the watch so it can offer an undo.
type swUndo struct {
	ID        string `json:"id"`
	Summary   string `json:"summary"`
	ExpiresIn int    `json:"expires_in"`
}

type swUndoEntry struct {
	handle  string
	restore func() error
	expires time.Time
}

type swUndoStore struct {
	now     func() time.Time // nil = time.Now
	mu      sync.Mutex
	entries map[string]swUndoEntry
}

func (st *swUndoStore) clock() time.Time {
	if st.now != nil {
		return st.now()
	}
	return time.Now()
}

// put keeps restore for the session `handle` and sweeps expired entries.
func (st *swUndoStore) put(handle, summary string, restore func() error) swUndo {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err) // crypto/rand does not fail on supported platforms
	}
	id := hex.EncodeToString(b[:])
	now := st.clock()

	st.mu.Lock()
	defer st.mu.Unlock()
	for k, e := range st.entries {
		if !now.Before(e.expires) {
			delete(st.entries, k)
		}
	}
	if st.entries == nil {
		st.entries = map[string]swUndoEntry{}
	}
	st.entries[id] = swUndoEntry{handle: handle, restore: restore, expires: now.Add(swUndoKeep)}
	return swUndo{ID: id, Summary: summary, ExpiresIn: swUndoOffer}
}

// take removes and returns the entry; errSwUndoGone when it is unknown,
// another session's, or expired.
func (st *swUndoStore) take(handle, id string) (func() error, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	e, ok := st.entries[id]
	if !ok || e.handle != handle {
		return nil, errSwUndoGone
	}
	delete(st.entries, id)
	if !st.clock().Before(e.expires) {
		return nil, errSwUndoGone
	}
	return e.restore, nil
}

// swUndos is the undo store, built on first use (Server is a bare struct
// literal everywhere).
func (s *Server) swUndos() *swUndoStore {
	s.swUndoOnce.Do(func() { s.swUndo = &swUndoStore{} })
	return s.swUndo
}

// swLog logs a smartwatch failure the watch only sees as a status.
func (s *Server) swLog(what string, err error) {
	if s.Logger != nil {
		s.Logger.Printf("smartwatch %s: %v", what, err)
	}
}

// handleSmartwatchUndo is POST /api/smartwatch/undo {id}.
func (s *Server) handleSmartwatchUndo(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil || req.ID == "" {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	sess, _ := currentSession(r) // none without Security: handle ""
	restore, err := s.swUndos().take(sess.Handle, req.ID)
	if err != nil {
		writeError(w, http.StatusGone, "this can no longer be undone")
		return
	}
	err = restore()
	var partial swPartialUndoError
	changed := errors.Is(err, unread.ErrCursorMoved) || errors.Is(err, unread.ErrEventChanged)
	switch {
	case errors.As(err, &partial) && changed:
		writeError(w, http.StatusConflict, fmt.Sprintf("%d of %d could not be undone: they changed since, so they were left alone; the rest were undone", partial.failed, partial.total))
	case errors.As(err, &partial):
		s.swLog("undo", err)
		writeError(w, http.StatusInternalServerError, fmt.Sprintf("%d of %d could not be undone; the rest were undone", partial.failed, partial.total))
	case changed:
		writeError(w, http.StatusConflict, "it changed since, so it was left alone")
	case err != nil:
		s.swLog("undo", err)
		writeError(w, http.StatusInternalServerError, "could not undo")
	default:
		writeJSON(w, http.StatusOK, map[string]any{"api_version": smartwatchAPIVersion, "undone": true})
	}
}
