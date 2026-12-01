package webui

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
)

const (
	swDefaultLimit = 20
	swMaxLimit     = 50
)

type swActivityQuery struct {
	UnreadOnly, HumansOnly bool
	Types                  []string // type filter keys ("pr.ci"), see swTypeFilters
	ResourceType           string   // with ResourceID; both or neither
	ResourceID             string
	Before                 string // the previous page's Next
	Limit                  int
}

// swList is a page of rows. Next is the cursor for the following page, ""
// at the end.
type swList struct {
	APIVersion int     `json:"api_version"`
	Rows       []swRow `json:"rows"`
	Next       string  `json:"next"`
}

// SmartwatchActivity is the body of GET /api/smartwatch/activity: one page of
// the global timeline, or of one resource's events. Read-only.
//
// The global timeline has no resource filter, so a resource's page is
// collected in rounds: fetch a page, keep the resource's events, and go on
// from the last fetched event's ts until enough match or a short page ends
// the timeline. A page can come back overfull (ties on its last ts are all
// included, see "Paging and same-ts clusters"), so a round may add more than
// it needs and the result may hold a few rows over the limit; none is lost.
func (s *Server) SmartwatchActivity(q swActivityQuery) (swList, error) {
	out := swList{APIVersion: smartwatchAPIVersion, Rows: []swRow{}}
	if (q.ResourceType == "") != (q.ResourceID == "") {
		return out, errors.New("resource type and id must be supplied together")
	}
	if q.Limit <= 0 {
		q.Limit = swDefaultLimit
	}
	if q.Limit > swMaxLimit {
		q.Limit = swMaxLimit
	}
	types, err := swEventTypes(q.Types)
	if err != nil {
		return out, err
	}
	match := s.swCmuxMatcher()
	before := q.Before
	for {
		evs, err := s.Timeline(TimelineQuery{
			UnreadOnly: q.UnreadOnly,
			HumansOnly: q.HumansOnly,
			EventTypes: types,
			Before:     before,
			Limit:      q.Limit,
		})
		if err != nil {
			return out, err
		}
		for _, ev := range evs {
			if q.ResourceType != "" && (ev.ResourceType != q.ResourceType || ev.ResourceID != q.ResourceID) {
				continue
			}
			row := swEventRow(ev)
			_, row.Cmux = match(ev.WorktreePaths)
			out.Rows = append(out.Rows, row)
		}
		if len(evs) < q.Limit {
			out.Next = ""
			return out, nil
		}
		before = evs[len(evs)-1].TS
		out.Next = before
		if len(out.Rows) >= q.Limit {
			return out, nil
		}
	}
}

func (s *Server) handleSmartwatchActivity(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	q := swActivityQuery{
		UnreadOnly:   v.Get("unread_only") == "1",
		HumansOnly:   v.Get("humans_only") == "1",
		ResourceType: v.Get("type"),
		ResourceID:   v.Get("id"),
		Before:       v.Get("before"),
		Limit:        swDefaultLimit,
	}
	if t := v.Get("types"); t != "" {
		q.Types = strings.Split(t, ",")
	}
	if l := v.Get("limit"); l != "" {
		n, err := strconv.Atoi(l)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		q.Limit = n
	}
	if (q.ResourceType == "") != (q.ResourceID == "") {
		writeError(w, http.StatusBadRequest, "type and id must be supplied together")
		return
	}
	if _, err := swEventTypes(q.Types); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	out, err := s.SmartwatchActivity(q)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read activity")
		return
	}
	writeJSON(w, http.StatusOK, out)
}
