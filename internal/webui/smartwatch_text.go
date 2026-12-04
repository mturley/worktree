package webui

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Limits for text sent to the watch, in runes, with the ellipsis counted
// inside them.
const swTitleMax, swSubMax, swBodyMax = 60, 40, 600

// swRow is one timeline row as the watch sees it. The watch sends back only
// ID (and MarkTS) for marks; the server resolves everything else.
type swRow struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Title   string `json:"title"`
	Sub     string `json:"sub"`
	TS      int64  `json:"ts"`
	Unread  bool   `json:"unread"`
	CanMark bool   `json:"can_mark,omitempty"`
	// MarkTS is the event's stored ts string, echoed back on marks.
	MarkTS string `json:"mark_ts,omitempty"`
	TaskID int64  `json:"task_id,omitempty"`
	// State and Priority are set on task rows only (Kind "T").
	State    string `json:"state,omitempty"`
	Priority string `json:"priority,omitempty"`
	Cmux     bool   `json:"cmux_switchable,omitempty"`
}

// Markdown and Slack mrkdwn stripping: an ordered set of regexps, applied
// before whitespace is collapsed.
var (
	swSlackLink = regexp.MustCompile(`<([^<>|]*)\|([^<>]*)>`)
	// Only spans that look like Slack tokens (@user, #channel, !here, URLs),
	// so "Option<T>" survives.
	swSlackAngle = regexp.MustCompile(`<((?:[@#!]|(?:https?|mailto|tel|ftp):)[^<>]*)>`)
	swMdLink     = regexp.MustCompile(`!?\[([^\]]*)\]\([^)]*\)`)
	swFence      = regexp.MustCompile("```")
	swCode       = regexp.MustCompile("`([^`]*)`")
	swBold       = regexp.MustCompile(`\*\*([^*]+)\*\*`)
	// Single-marker emphasis only at word edges, so snake_case and 2*3 survive.
	swEmStar  = regexp.MustCompile(`(^|[\s(])\*([^\s*](?:[^*]*[^\s*])?)\*($|[\s).,;:!?])`)
	swEmUnder = regexp.MustCompile(`(^|[\s(])_([^\s_](?:[^_]*[^\s_])?)_($|[\s).,;:!?])`)
	swStrike  = regexp.MustCompile(`(^|[\s(])~([^\s~](?:[^~]*[^\s~])?)~($|[\s).,;:!?])`)
	swHeading = regexp.MustCompile(`(?m)^[ \t]*#{1,6}[ \t]+`)
	swQuote   = regexp.MustCompile(`(?m)^[ \t]*(?:&gt;|>)[ \t]?`)
	swSpaces  = regexp.MustCompile(`[ \t\f\v\r]+`)
	swBlanks  = regexp.MustCompile(`\n{3,}`)
)

// swStrip removes Markdown and Slack mrkdwn markers, keeping line breaks.
func swStrip(s string) string {
	s = swSlackLink.ReplaceAllString(s, "$2")
	s = swSlackAngle.ReplaceAllString(s, "$1")
	// After token stripping, so an escaped "&lt;@U1&gt;" is not made a token.
	s = strings.NewReplacer("&lt;", "<", "&gt;", ">", "&amp;", "&").Replace(s)
	s = swMdLink.ReplaceAllString(s, "$1")
	s = swFence.ReplaceAllString(s, "")
	s = swCode.ReplaceAllString(s, "$1")
	s = swBold.ReplaceAllString(s, "$1")
	for _, re := range []*regexp.Regexp{swEmStar, swEmUnder, swStrike} {
		// Twice, so adjacent spans that share a space both match.
		s = re.ReplaceAllString(s, "$1$2$3")
		s = re.ReplaceAllString(s, "$1$2$3")
	}
	s = swHeading.ReplaceAllString(s, "")
	s = swQuote.ReplaceAllString(s, "")
	return s
}

// swCut shortens s to at most max runes, ending in "…" when it cut.
func swCut(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	if max <= 0 {
		return ""
	}
	return string(r[:max-1]) + "…"
}

// swText returns s as plain text on one line, cut to max runes.
func swText(s string, max int) string {
	s = swStrip(s)
	s = strings.Join(strings.Fields(s), " ")
	return swCut(s, max)
}

// swBody returns s as plain text keeping single line breaks (blank-line runs
// collapse to one blank line), cut to max runes.
func swBody(s string, max int) string {
	s = swStrip(strings.ReplaceAll(s, "\r\n", "\n"))
	lines := strings.Split(s, "\n")
	for i, l := range lines {
		lines[i] = strings.TrimSpace(swSpaces.ReplaceAllString(l, " "))
	}
	s = swBlanks.ReplaceAllString(strings.Join(lines, "\n"), "\n\n")
	return swCut(strings.TrimSpace(s), max)
}

// swUnix parses an RFC3339 (or RFC3339Nano) time into Unix seconds; 0 on failure.
func swUnix(ts string) int64 {
	t, err := time.Parse(time.RFC3339Nano, ts)
	if err != nil {
		return 0
	}
	return t.Unix()
}

// swKind is the one-letter kind the watch draws an icon for. CI events win
// over the PR they belong to.
func swKind(resourceType, eventType string) string {
	if strings.HasPrefix(eventType, "ci_") {
		return "C"
	}
	switch resourceType {
	case "pr":
		return "P"
	case "jira":
		return "J"
	case "slack":
		return "S"
	case "task":
		return "T"
	case "link":
		return "L"
	}
	return "?"
}

// swEventRow shapes a timeline event for the watch. Cmux is left for the
// caller, which knows the worktree workspaces.
func swEventRow(ev TimelineEvent) swRow {
	title := ev.Title
	if title == "" {
		title = ev.TypeLabel
	}
	label := ev.ResourceTitle
	if label == "" {
		label = ev.ResourceID
	}
	sub := label
	if label != "" && ev.Author != "" {
		sub += " · "
	}
	sub += ev.Author
	row := swRow{
		ID:      ev.ID,
		Kind:    swKind(ev.ResourceType, ev.Type),
		Title:   swText(title, swTitleMax),
		Sub:     swText(sub, swSubMax),
		TS:      swUnix(ev.TS),
		Unread:  ev.Unread,
		MarkTS:  ev.TS,
		CanMark: (ev.CanMarkUnread || ev.Unread) && ev.ResourceType != "slack",
	}
	if ev.ResourceType == "task" {
		if id, err := strconv.ParseInt(ev.ResourceID, 10, 64); err == nil {
			row.TaskID = id
		}
	}
	return row
}
