package webui

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/mturley/worktree/internal/browseropen"
	"github.com/mturley/worktree/internal/cmux"
)

// swDecodeItem reads {kind, id} and resolves it, answering the error status
// itself: 400 for a bad item, 404 for an unknown one.
func (s *Server) swDecodeItem(w http.ResponseWriter, r *http.Request) (paths []string, link string, ok bool) {
	var req struct {
		Kind string `json:"kind"`
		ID   string `json:"id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return nil, "", false
	}
	paths, link, err := s.swResolve(swItem{Kind: req.Kind, ID: req.ID})
	switch {
	case errors.Is(err, errSwBadItem):
		writeError(w, http.StatusBadRequest, "bad item")
	case errors.Is(err, errSwItemNotFound):
		writeError(w, http.StatusNotFound, "item not found")
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not resolve the item")
	default:
		return paths, link, true
	}
	return nil, "", false
}

// handleSmartwatchOpenDesktop is POST /api/smartwatch/open-desktop: opens the
// item's web UI page in this machine's default browser (never cmux's).
func (s *Server) handleSmartwatchOpenDesktop(w http.ResponseWriter, r *http.Request) {
	_, link, ok := s.swDecodeItem(w, r)
	if !ok {
		return
	}
	url := fmt.Sprintf("http://127.0.0.1:%d%s", s.Port, link)
	open := s.openURL
	if open == nil {
		open = browseropen.Default
	}
	if err := open(url); err != nil {
		if s.Logger != nil {
			s.Logger.Printf("smartwatch open-desktop: %v", err)
		}
		writeError(w, http.StatusInternalServerError, "could not open the browser")
		return
	}
	writeJSON(w, http.StatusOK, struct {
		APIVersion int    `json:"api_version"`
		Opened     bool   `json:"opened"`
		URL        string `json:"url"`
	}{smartwatchAPIVersion, true, url})
}

// handleSmartwatchCmuxSwitch is POST /api/smartwatch/cmux-switch: selects the
// cmux workspace of the item's worktree, as handleCmuxSelect does.
func (s *Server) handleSmartwatchCmuxSwitch(w http.ResponseWriter, r *http.Request) {
	if !s.cmuxEnabled() {
		writeError(w, http.StatusConflict, "cmux is not available")
		return
	}
	paths, _, ok := s.swDecodeItem(w, r)
	if !ok {
		return
	}
	ws, found := s.swCmuxMatcher()(paths)
	if !found {
		writeError(w, http.StatusNotFound, "no cmux workspace for this item")
		return
	}
	if err := cmux.SelectWorkspace(ws.Ref); err != nil {
		if s.Logger != nil {
			s.Logger.Printf("smartwatch cmux-switch: %v", err)
		}
		writeError(w, http.StatusBadGateway, "cmux could not switch workspace")
		return
	}
	cmux.Activate()
	writeJSON(w, http.StatusOK, struct {
		APIVersion int    `json:"api_version"`
		Workspace  string `json:"workspace"`
	}{smartwatchAPIVersion, ws.DisplayTitle()})
}
