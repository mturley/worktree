package webui

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mturley/worktree/internal/tasks"
	"github.com/mturley/worktree/internal/unread"
)

// Mark all read from the watch is two calls: a preview that pins exactly what
// would be marked under a token, and a confirm that marks that set only. See
// "Mark all read" in docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md.
const (
	swPreviewKeep    = 120 * time.Second
	swMarkAllMax     = 500  // the most events one mark all read lists and marks
	swMarkAllScanMax = 2000 // the most in-scope unread events read to judge cursor moves
	swMarkAllPage    = 100
	swPreviewRows    = 20
)

var errSwPreviewGone = errors.New("preview expired")

// swMarkScope is what a mark all read covers: the screen it was asked from
// and that screen's filters. Unread only is implied.
type swMarkScope struct {
	Kind       string   `json:"kind"` // all, activity, resource, tasks, task, task_activity
	Type       string   `json:"type"` // resource
	ID         string   `json:"id"`   // resource
	TaskID     int64    `json:"task_id"`
	HumansOnly bool     `json:"humans_only"`
	Types      []string `json:"types"` // type filter keys, see swTypeFilters
	// View is the Tasks screen's view, for the tasks scope; nil is the default.
	View *swTaskView `json:"view,omitempty"`
}

// swPreview is POST /mark-all/preview's answer.
type swPreview struct {
	APIVersion int     `json:"api_version"`
	Token      string  `json:"token"` // "" when there is nothing to mark
	Total      int     `json:"total"`
	Summary    string  `json:"summary"`
	Rows       []swRow `json:"rows"`
	More       int     `json:"more"`
	Kept       int     `json:"kept"`       // in-scope unread the filters leave out
	SlackKept  int     `json:"slack_kept"` // in-scope unread Slack messages, never marked here
}

// swMarkResult is POST /mark-all's answer.
type swMarkResult struct {
	APIVersion int     `json:"api_version"`
	Marked     int     `json:"marked"`
	Summary    string  `json:"summary"`
	Undo       *swUndo `json:"undo,omitempty"`
	Error      string  `json:"error,omitempty"`
}

type swMarkEvent struct{ ID, TS string }

// swMarkOp is one resource's share of a mark all read: a cursor move to
// Through when Through is set, else one event mark per entry of Events.
type swMarkOp struct {
	ResType, ResID string
	Through        string
	Events         []swMarkEvent
}

type swPreviewEntry struct {
	handle  string
	ops     []swMarkOp
	rows    []swRow // the rows the preview listed, for the undo's own preview
	expires time.Time
}

// swPreviewStore keeps pinned previews, as swUndoStore keeps undos.
type swPreviewStore struct {
	now     func() time.Time // nil = time.Now
	mu      sync.Mutex
	entries map[string]swPreviewEntry
}

func (st *swPreviewStore) clock() time.Time {
	if st.now != nil {
		return st.now()
	}
	return time.Now()
}

// put keeps ops (and the rows the preview listed) for the session `handle`,
// sweeping expired entries, and returns the token that names them.
func (st *swPreviewStore) put(handle string, ops []swMarkOp, rows []swRow) string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err) // crypto/rand does not fail on supported platforms
	}
	token := hex.EncodeToString(b[:])
	now := st.clock()

	st.mu.Lock()
	defer st.mu.Unlock()
	for k, e := range st.entries {
		if !now.Before(e.expires) {
			delete(st.entries, k)
		}
	}
	if st.entries == nil {
		st.entries = map[string]swPreviewEntry{}
	}
	st.entries[token] = swPreviewEntry{handle: handle, ops: ops, rows: rows, expires: now.Add(swPreviewKeep)}
	return token
}

// take removes and returns the entry; errSwPreviewGone when it is unknown,
// another session's, or expired.
func (st *swPreviewStore) take(handle, token string) ([]swMarkOp, []swRow, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	e, ok := st.entries[token]
	if !ok || e.handle != handle {
		return nil, nil, errSwPreviewGone
	}
	delete(st.entries, token)
	if !st.clock().Before(e.expires) {
		return nil, nil, errSwPreviewGone
	}
	return e.ops, e.rows, nil
}

// swPreviews is the preview store, built on first use.
func (s *Server) swPreviews() *swPreviewStore {
	s.swPreviewOnce.Do(func() { s.swPreview = &swPreviewStore{} })
	return s.swPreview
}

// errSwBadScope is a scope the request got wrong (a 400).
type errSwBadScope struct{ msg string }

func (e errSwBadScope) Error() string { return e.msg }

// swScopeQuery maps a scope onto the timeline: the query listing it with its
// filters, the same without them, and a filter in Go for what the timeline
// cannot select (one task's events).
func swScopeQuery(sc swMarkScope) (listed, inScope TimelineQuery, keep func(TimelineEvent) bool, err error) {
	keep = func(TimelineEvent) bool { return true }
	switch sc.Kind {
	case "all":
		sc.HumansOnly, sc.Types = false, nil // home: everything unread
	case "activity":
	case "resource":
		if sc.Type == "" || sc.ID == "" {
			return listed, inScope, nil, errSwBadScope{"a resource scope needs type and id"}
		}
		// The timeline filters by resource in SQL, task events of tasks
		// linking it included, as the resource's activity list shows them.
		inScope.ResourceType, inScope.ResourceID = sc.Type, sc.ID
	case "tasks":
		// Narrowed to the listed (open) tasks by smartwatchPreview.
		inScope.ResourceTypes = []string{taskResourceType}
	case "task":
		if sc.TaskID <= 0 {
			return listed, inScope, nil, errSwBadScope{"a task scope needs task_id"}
		}
		// A timeline resource filter of type "task" would select the tasks
		// LINKING a task resource, not this task's own events: filter here.
		inScope.ResourceTypes = []string{taskResourceType}
		id := strconv.FormatInt(sc.TaskID, 10)
		keep = func(ev TimelineEvent) bool { return ev.ResourceType == taskResourceType && ev.ResourceID == id }
	case "task_activity":
		// Read from the task's activity feed, not the timeline: see
		// swCollectTaskFeed.
		if sc.TaskID <= 0 {
			return listed, inScope, nil, errSwBadScope{"a task_activity scope needs task_id"}
		}
	default:
		return listed, inScope, nil, errSwBadScope{fmt.Sprintf("unknown scope kind %q", sc.Kind)}
	}
	types, err := swEventTypes(sc.Types)
	if err != nil {
		return listed, inScope, nil, errSwBadScope{err.Error()}
	}
	inScope.UnreadOnly = true
	listed = inScope
	listed.HumansOnly = sc.HumansOnly
	listed.EventTypes = types
	return listed, inScope, keep, nil
}

// swCollect reads up to max unread events of q that keep accepts, newest
// first, paging through the timeline. complete is false when more remain.
func (s *Server) swCollect(q TimelineQuery, keep func(TimelineEvent) bool, max int) (out []TimelineEvent, complete bool, err error) {
	seen := map[string]bool{}
	q.Limit = swMarkAllPage
	for {
		page, err := s.Timeline(q)
		if err != nil {
			return nil, false, err
		}
		for _, ev := range page {
			if seen[ev.ID] || !keep(ev) {
				continue
			}
			if len(out) == max {
				return out, false, nil
			}
			seen[ev.ID] = true
			out = append(out, ev)
		}
		// A page overfills with its boundary's ties, so a strict cursor
		// at its last ts skips nothing.
		if len(page) < q.Limit {
			return out, true, nil
		}
		q.Before = page[len(page)-1].TS
	}
}

// swCollectTaskFeed is swCollect over a task's "all" activity feed (its own
// events plus its linked resources'), paged by TaskActivity: the unread
// events keep accepts, newest first, at most max. complete is false when more
// remain. A missing task is tasks.ErrNotFound.
func (s *Server) swCollectTaskFeed(taskID int64, keep func(TimelineEvent) bool, max int) (out []TimelineEvent, complete bool, err error) {
	seen := map[string]bool{}
	before := ""
	for {
		page, err := s.TaskActivity(taskID, "all", "", "", before, swMarkAllPage)
		if err != nil {
			return nil, false, err
		}
		for _, ev := range page {
			if seen[ev.ID] || !ev.Unread || !keep(ev) {
				continue
			}
			if len(out) == max {
				return out, false, nil
			}
			seen[ev.ID] = true
			out = append(out, ev)
		}
		if len(page) < swMarkAllPage {
			return out, true, nil
		}
		before = page[len(page)-1].TS
	}
}

func swIsSlack(ev TimelineEvent) bool { return ev.ResourceType == "slack" || ev.Source == "slack" }

// swMarkSummary names counts per source as the web UI's checkboxes do:
// "9 GitHub · 4 Jira · 1 task".
func swMarkSummary(evs []TimelineEvent) string {
	var gh, jira, task, other int
	for _, ev := range evs {
		switch ev.ResourceType {
		case "pr":
			gh++
		case "jira":
			jira++
		case taskResourceType:
			task++
		default:
			other++
		}
	}
	var parts []string
	if gh > 0 {
		parts = append(parts, fmt.Sprintf("%d GitHub", gh))
	}
	if jira > 0 {
		parts = append(parts, fmt.Sprintf("%d Jira", jira))
	}
	if task == 1 {
		parts = append(parts, "1 task")
	} else if task > 1 {
		parts = append(parts, fmt.Sprintf("%d tasks", task))
	}
	if other > 0 {
		parts = append(parts, fmt.Sprintf("%d other", other))
	}
	return strings.Join(parts, " · ")
}

// smartwatchPreview is POST /api/smartwatch/mark-all/preview: what a mark all
// read of sc would mark, pinned under a token for the session `handle`.
//
// A resource's cursor moves only when the listed events are all of its
// in-scope unread up to the newest listed one; otherwise each listed event
// is marked on its own, so events the filters hide stay unread. Slack events
// are never listed. Read-only, apart from the in-memory pin.
func (s *Server) smartwatchPreview(handle string, sc swMarkScope) (swPreview, error) {
	out := swPreview{APIVersion: smartwatchAPIVersion, Rows: []swRow{}}
	lq, sq, keep, err := swScopeQuery(sc)
	if err != nil {
		return out, err
	}
	if sc.Kind == "tasks" {
		// The Tasks screen's tasks only, as SmartwatchTasks lists them for the
		// scope's view: never events of a task the screen did not show.
		view := swDefaultTaskView()
		if sc.View != nil {
			view = *sc.View
		}
		ts, err := s.swListedTasks(view)
		if err != nil {
			return out, err
		}
		ids := make(map[string]bool, len(ts))
		for _, t := range ts {
			ids[strconv.FormatInt(t.ID, 10)] = true
		}
		keep = func(ev TimelineEvent) bool { return ev.ResourceType == taskResourceType && ids[ev.ResourceID] }
	}
	notSlack := func(ev TimelineEvent) bool { return !swIsSlack(ev) && keep(ev) }
	var listed, inScope []TimelineEvent
	var complete bool
	if sc.Kind == "task_activity" {
		types, _ := swEventTypes(sc.Types) // validated by swScopeQuery
		filtered := swTaskFeedFilter(false, sc.HumansOnly, types)
		listed, _, err = s.swCollectTaskFeed(sc.TaskID, func(ev TimelineEvent) bool { return !swIsSlack(ev) && filtered(ev) }, swMarkAllMax)
		if err != nil {
			return out, err
		}
		inScope, complete, err = s.swCollectTaskFeed(sc.TaskID, func(TimelineEvent) bool { return true }, swMarkAllScanMax)
		if err != nil {
			return out, err
		}
	} else {
		listed, _, err = s.swCollect(lq, notSlack, swMarkAllMax)
		if err != nil {
			return out, err
		}
		inScope, complete, err = s.swCollect(sq, keep, swMarkAllScanMax)
		if err != nil {
			return out, err
		}
	}

	listedIDs := make(map[string]bool, len(listed))
	for _, ev := range listed {
		listedIDs[ev.ID] = true
	}
	inScopeNonSlack := 0
	for _, ev := range inScope {
		if swIsSlack(ev) {
			out.SlackKept++
		} else {
			inScopeNonSlack++
		}
	}
	out.Total = len(listed)
	out.Kept = max(0, inScopeNonSlack-len(listed))
	out.Summary = swMarkSummary(listed)
	if len(listed) == 0 {
		return out, nil
	}

	// One op per resource, in the order its newest listed event comes.
	type key struct{ t, id string }
	byRes := map[key]*swMarkOp{}
	var order []key
	for _, ev := range listed {
		k := key{ev.ResourceType, ev.ResourceID}
		op := byRes[k]
		if op == nil {
			op = &swMarkOp{ResType: k.t, ResID: k.id, Through: ev.TS} // newest first
			byRes[k] = op
			order = append(order, k)
		}
		op.Events = append(op.Events, swMarkEvent{ID: ev.ID, TS: ev.TS})
	}
	// A cursor move is safe only when every in-scope unread event of the
	// resource at or before Through is listed, which a truncated scan
	// cannot tell.
	for _, ev := range inScope {
		op := byRes[key{ev.ResourceType, ev.ResourceID}]
		if op != nil && ev.TS <= op.Through && !listedIDs[ev.ID] {
			op.Through = ""
		}
	}
	ops := make([]swMarkOp, 0, len(order))
	for _, k := range order {
		op := *byRes[k]
		if !complete {
			op.Through = ""
		}
		ops = append(ops, op)
	}

	match := s.swCmuxMatcher()
	for _, ev := range listed[:min(len(listed), swPreviewRows)] {
		row := swEventRow(ev)
		_, row.Cmux = match(ev.WorktreePaths)
		out.Rows = append(out.Rows, row)
	}
	out.More = len(listed) - len(out.Rows)
	out.Token = s.swPreviews().put(handle, ops, out.Rows)
	return out, nil
}

// swPartialUndoError is a multi-entry undo of which some entries could not be
// restored; the others were. It wraps the first entry's error.
type swPartialUndoError struct {
	failed, total int
	err           error
}

func (e swPartialUndoError) Error() string {
	return fmt.Sprintf("%d of %d entries could not be restored", e.failed, e.total)
}

func (e swPartialUndoError) Unwrap() error { return e.err }

// swCursorStillCovers reports whether moving op's cursor to op.Through still
// marks only op's listed events: no other event of the resource reads as
// unread at or before Through now. One marked unread elsewhere since the
// preview, or a same-second arrival at Through, rules the move out.
func (s *Server) swCursorStillCovers(op swMarkOp) (bool, error) {
	through, err := time.Parse(time.RFC3339Nano, op.Through)
	if err != nil {
		return false, nil // unparseable: per-event marks are always exact
	}
	q := TimelineQuery{UnreadOnly: true, Before: through.Add(time.Second).UTC().Format(time.RFC3339)}
	if op.ResType == taskResourceType {
		q.ResourceTypes = []string{taskResourceType}
	} else {
		q.ResourceType, q.ResourceID = op.ResType, op.ResID
	}
	evs, complete, err := s.swCollect(q, func(ev TimelineEvent) bool {
		return ev.ResourceType == op.ResType && ev.ResourceID == op.ResID && ev.TS <= op.Through
	}, swMarkAllScanMax)
	if err != nil || !complete {
		return false, err
	}
	listed := make(map[string]bool, len(op.Events))
	for _, e := range op.Events {
		listed[e.ID] = true
	}
	for _, ev := range evs {
		if !listed[ev.ID] {
			return false, nil
		}
	}
	return true, nil
}

// smartwatchMarkAll is POST /api/smartwatch/mark-all: marks exactly what the
// preview `token` pinned. Every op that lands joins one undo; a failing op
// does not stop the rest, and the first failure is reported in Error beside
// the undo for what landed. errSwPreviewGone for an unknown, used, expired or
// other session's token.
func (s *Server) smartwatchMarkAll(handle, token string) (swMarkResult, error) {
	out := swMarkResult{APIVersion: smartwatchAPIVersion}
	ops, rows, err := s.swPreviews().take(handle, token)
	if err != nil {
		return out, err
	}
	var restores []func() error
	changed := map[string]bool{} // events whose mark the undo would take back
	var firstErr error
	fail := func(err error) {
		if firstErr == nil {
			firstErr = err
		}
	}
	for _, op := range ops {
		if op.Through != "" {
			safe, err := s.swCursorStillCovers(op)
			if err != nil {
				fail(err)
				continue
			}
			if !safe {
				op.Through = "" // mark the listed events one by one instead
			}
		}
		if op.Through != "" {
			ch, err := unread.Mark(s.DB, op.ResType, op.ResID, op.Through)
			if err != nil {
				fail(err)
				continue
			}
			out.Marked += len(op.Events)
			if ch.Previous == nil || *ch.Previous != ch.Current || len(ch.ClearedUnread) > 0 {
				// The move covers every listed event of the resource.
				for _, ev := range op.Events {
					changed[ev.ID] = true
				}
				t, id := op.ResType, op.ResID
				restores = append(restores, func() error {
					return unread.Restore(s.DB, t, id, ch.Current, ch.Previous, ch.ClearedUnread...)
				})
			}
			continue
		}
		for _, ev := range op.Events {
			ch, err := s.MarkEventRead(ev.ID, ev.TS)
			if err != nil {
				fail(err)
				continue
			}
			out.Marked++
			if ch.Changed {
				changed[ev.ID] = true
				restores = append(restores, func() error {
					_, err := s.RestoreEventRead(ch.ID, ch.TS, ch.Previous)
					return err
				})
			}
		}
	}
	out.Summary = fmt.Sprintf("Marked %d read", out.Marked)
	if len(restores) > 0 {
		// The undo's preview describes what the undo changes: the events
		// whose mark landed and changed something, in listed order.
		var undoRows []swRow
		for _, r := range rows {
			if changed[r.ID] {
				undoRows = append(undoRows, r)
			}
		}
		info := swUndoInfo{
			Summary:  out.Summary,
			Action:   fmt.Sprintf("Mark %d unread again", len(changed)),
			Question: fmt.Sprintf("Mark these %d unread again?", len(changed)),
			Total:    len(changed),
			Rows:     undoRows,
		}
		if len(changed) == 1 {
			info.Question = "Mark this unread again?"
		}
		u := s.swUndos().put(handle, info, func() error {
			// Each entry is restored if it can be, as the web UI's undoAll
			// does; the rest are reported.
			var first error
			failed := 0
			for i := len(restores) - 1; i >= 0; i-- {
				if err := restores[i](); err != nil {
					failed++
					if first == nil {
						first = err
					}
				}
			}
			if failed > 0 && len(restores) > 1 {
				return swPartialUndoError{failed: failed, total: len(restores), err: first}
			}
			return first
		})
		out.Undo = &u
	}
	if firstErr != nil {
		out.Error = "some entries could not be marked"
	}
	return out, nil
}

// handleSmartwatchMarkAllPreview is POST /api/smartwatch/mark-all/preview,
// body swMarkScope.
func (s *Server) handleSmartwatchMarkAllPreview(w http.ResponseWriter, r *http.Request) {
	var sc swMarkScope
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&sc); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	sess, _ := currentSession(r) // none without Security: handle ""
	out, err := s.smartwatchPreview(sess.Handle, sc)
	var bad errSwBadScope
	switch {
	case errors.As(err, &bad):
		writeError(w, http.StatusBadRequest, bad.msg)
	case errors.Is(err, tasks.ErrNotFound):
		writeError(w, http.StatusNotFound, "task not found")
	case err != nil:
		s.swLog("mark-all preview", err)
		writeError(w, http.StatusInternalServerError, "could not read what to mark")
	default:
		writeJSON(w, http.StatusOK, out)
	}
}

// handleSmartwatchMarkAll is POST /api/smartwatch/mark-all {token}.
func (s *Server) handleSmartwatchMarkAll(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil || req.Token == "" {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	sess, _ := currentSession(r)
	out, err := s.smartwatchMarkAll(sess.Handle, req.Token)
	switch {
	case errors.Is(err, errSwPreviewGone):
		writeError(w, http.StatusGone, "this preview has expired; ask again")
	case err != nil:
		s.swLog("mark-all", err)
		writeError(w, http.StatusInternalServerError, "could not mark")
	default:
		writeJSON(w, http.StatusOK, out)
	}
}
