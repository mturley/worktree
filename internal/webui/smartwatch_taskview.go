package webui

import (
	"fmt"
	"net/url"
	"sort"

	"github.com/mturley/worktree/internal/tasks"
)

// The Tasks tab's group headings, as the web UI's TASK_GROUP_LABEL.
const (
	swHeadInProgress = "In progress"
	swHeadStarred    = "Starred"
	swHeadOther      = "Other tasks"
	swHeadCompleted  = "Completed"
)

// swTaskView is how the watch's Tasks tab groups and orders its list: the
// web UI's task list preferences (ui/src/lib/taskSections.ts). Sort is one of
// priority, state, due, updated, custom.
type swTaskView struct {
	PinInProgress   bool   `json:"pin_in_progress"`
	PinStarred      bool   `json:"pin_starred"`
	ShowCompleted   bool   `json:"show_completed"`
	IncludeArchived bool   `json:"include_archived"`
	Sort            string `json:"sort"`
}

// swDefaultTaskView is the view when the watch sends nothing.
func swDefaultTaskView() swTaskView {
	return swTaskView{PinInProgress: true, PinStarred: true, Sort: "priority"}
}

// swParseTaskView reads pin_in_progress, pin_starred, show_completed,
// include_archived and sort from a query. A flag is 1/true or 0/false; an
// absent parameter keeps its default. Anything else is an error.
func swParseTaskView(q url.Values) (swTaskView, error) {
	v := swDefaultTaskView()
	for _, f := range []struct {
		name string
		dst  *bool
	}{
		{"pin_in_progress", &v.PinInProgress},
		{"pin_starred", &v.PinStarred},
		{"show_completed", &v.ShowCompleted},
		{"include_archived", &v.IncludeArchived},
	} {
		switch s := q.Get(f.name); s {
		case "":
		case "1", "true":
			*f.dst = true
		case "0", "false":
			*f.dst = false
		default:
			return v, fmt.Errorf("invalid %s", f.name)
		}
	}
	if s := q.Get("sort"); s != "" {
		v.Sort = s
	}
	if _, ok := swTaskLess(v.Sort); !ok {
		return v, fmt.Errorf("unknown sort")
	}
	return v, nil
}

// swTaskGroup is one headed run of the Tasks list. Heading is "" for the
// single unheaded group of a list with nothing pinned or completed.
type swTaskGroup struct {
	Heading string
	Tasks   []tasks.Task
}

func swByMaster(a, b tasks.Task) int {
	switch {
	case a.Rank < b.Rank:
		return -1
	case a.Rank > b.Rank:
		return 1
	case a.ID < b.ID:
		return -1
	case a.ID > b.ID:
		return 1
	}
	return 0
}

func swCmpStr(a, b string) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

func swPriorityIndex(p tasks.Priority) int {
	switch p {
	case tasks.PriorityHigh:
		return 0
	case tasks.PriorityMedium:
		return 1
	case tasks.PriorityLow:
		return 2
	}
	return 3
}

// swTaskLess is a sort's comparator, the web UI's SORTS table.
func swTaskLess(sortName string) (func(a, b tasks.Task) int, bool) {
	switch sortName {
	case "custom":
		return swByMaster, true
	case "priority":
		return func(a, b tasks.Task) int {
			if c := swPriorityIndex(a.Priority) - swPriorityIndex(b.Priority); c != 0 {
				return c
			}
			return swByMaster(a, b)
		}, true
	case "state":
		idx := func(t tasks.Task) int {
			if t.State == tasks.StateInProgress {
				return 0
			}
			return 1
		}
		return func(a, b tasks.Task) int {
			if c := idx(a) - idx(b); c != 0 {
				return c
			}
			return swByMaster(a, b)
		}, true
	case "due":
		return func(a, b tasks.Task) int {
			switch {
			case a.Due != "" && b.Due != "":
				if c := swCmpStr(a.Due, b.Due); c != 0 {
					return c
				}
			case a.Due != "":
				return -1
			case b.Due != "":
				return 1
			}
			return swByMaster(a, b)
		}, true
	case "updated":
		return func(a, b tasks.Task) int {
			if c := swCmpStr(b.UpdatedAt, a.UpdatedAt); c != 0 {
				return c
			}
			return swByMaster(a, b)
		}, true
	}
	return nil, false
}

// swTaskGroups groups and orders ts as the web UI's buildSections does for
// the same options, flattened to one group per heading: In progress (pinned),
// Starred (pinned, not in progress), the rest, then Completed (newest first)
// when shown. Empty groups are left out. Archived done tasks are expected to
// be dropped by the caller's tasks.List (IncludeArchived); here they are
// filtered again so the function stands alone. An unknown sort is treated as
// the master order.
func swTaskGroups(ts []tasks.Task, v swTaskView) []swTaskGroup {
	cmp, ok := swTaskLess(v.Sort)
	if !ok {
		cmp = swByMaster
	}
	var open, done []tasks.Task
	for _, t := range ts {
		if t.State == tasks.StateDone {
			if v.ShowCompleted && (v.IncludeArchived || !t.Archived) {
				done = append(done, t)
			}
			continue
		}
		open = append(open, t)
	}
	sort.SliceStable(open, func(i, j int) bool { return cmp(open[i], open[j]) < 0 })
	sort.SliceStable(done, func(i, j int) bool {
		if c := swCmpStr(done[j].CompletedAt, done[i].CompletedAt); c != 0 {
			return c < 0
		}
		return swByMaster(done[i], done[j]) < 0
	})

	var inProgress, starred, rest []tasks.Task
	for _, t := range open {
		switch {
		case v.PinInProgress && t.State == tasks.StateInProgress:
			inProgress = append(inProgress, t)
		case v.PinStarred && t.Starred:
			starred = append(starred, t)
		default:
			rest = append(rest, t)
		}
	}
	// Headings appear only when something is pinned or completed is shown.
	headed := v.PinInProgress || v.PinStarred || v.ShowCompleted
	head := func(h string) string {
		if headed {
			return h
		}
		return ""
	}
	var out []swTaskGroup
	for _, g := range []swTaskGroup{
		{head(swHeadInProgress), inProgress},
		{head(swHeadStarred), starred},
		{head(swHeadOther), rest},
		{head(swHeadCompleted), done},
	} {
		if len(g.Tasks) > 0 {
			out = append(out, g)
		}
	}
	return out
}
