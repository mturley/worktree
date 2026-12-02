package webui

import (
	"net/http"
	"sort"
	"strings"
)

// swResourceTimes returns the newest event time of every resource that has
// one, keyed by "<type>\x00<id>", in one query.
func (s *Server) swResourceTimes() (map[string]string, error) {
	rows, err := s.DB.Query(`SELECT er.resource_type, er.resource_id, MAX(e.ts)
		FROM watcher_event_resources er JOIN watcher_events e ON e.id = er.event_id
		GROUP BY er.resource_type, er.resource_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var typ, id, ts string
		if err := rows.Scan(&typ, &id, &ts); err != nil {
			return nil, err
		}
		out[typ+"\x00"+id] = ts
	}
	return out, rows.Err()
}

// SmartwatchResources is the body of GET /api/smartwatch/resources: every
// followed resource, newest activity first (resources with none last, in
// AllResources order). Read-only. A row's id is the raw "<type>:<id>" that
// swResolve takes back, not the URL-encoded UI key.
func (s *Server) SmartwatchResources() (swList, error) {
	out := swList{APIVersion: smartwatchAPIVersion, Rows: []swRow{}}
	all, err := s.AllResources()
	if err != nil {
		return out, err
	}
	times, err := s.swResourceTimes()
	if err != nil {
		return out, err
	}
	match := s.swCmuxMatcher()
	for _, r := range all {
		title := r.CustomName
		if title == "" {
			title = r.Title
		}
		if title == "" {
			title = r.ID
		}
		var parts []string
		switch r.Type {
		case "jira":
			parts = append(parts, r.Status)
		case "pr":
			parts = append(parts, r.State, r.CIStatus)
		case "slack":
			parts = append(parts, "thread")
		}
		paths := make([]string, 0, len(r.Worktrees))
		for _, w := range r.Worktrees {
			paths = append(paths, w.Path)
		}
		if len(r.Worktrees) > 0 {
			parts = append(parts, r.Worktrees[0].Branch)
		}
		var kept []string
		for _, p := range parts {
			if p != "" {
				kept = append(kept, p)
			}
		}
		_, sw := match(paths)
		out.Rows = append(out.Rows, swRow{
			ID:     r.Type + ":" + r.ID,
			Kind:   swKind(r.Type, ""),
			Title:  swText(title, swTitleMax),
			Sub:    swText(strings.Join(kept, " · "), swSubMax),
			TS:     swUnix(times[r.Type+"\x00"+r.ID]),
			Unread: r.UnreadCount > 0,
			Cmux:   sw,
		})
	}
	sort.SliceStable(out.Rows, func(i, j int) bool { return out.Rows[i].TS > out.Rows[j].TS })
	return out, nil
}

func (s *Server) handleSmartwatchResources(w http.ResponseWriter, r *http.Request) {
	out, err := s.SmartwatchResources()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read resources")
		return
	}
	writeJSON(w, http.StatusOK, out)
}
