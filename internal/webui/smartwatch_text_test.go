package webui

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestSwText(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		in   string
		max  int
		want string
	}{
		{"markdown", "Fix **the** [login](https://x) bug", 60, "Fix the login bug"},
		{"whitespace", "line one\n\nline   two", 60, "line one line two"},
		{"heading quote code", "# Heading\n> quote `code`", 60, "Heading quote code"},
		{"slack mrkdwn", "<@U123> said *hi* _there_ ~gone~", 60, "@U123 said hi there gone"},
		{"slack link", "see <https://x.y|the docs> now", 60, "see the docs now"},
		{"slack bare url", "see <https://x.y> now", 60, "see https://x.y now"},
		{"slack channel", "in <#C1|dev>", 60, "in dev"},
		{"generic angle kept", "Add Option<T> handling", 60, "Add Option<T> handling"},
		{"slack entities", "a &amp; b &lt;c&gt;", 60, "a & b <c>"},
		{"escaped token stays text", "&lt;@U1&gt;", 60, "<@U1>"},
		{"snake_case kept", "call my_func_name now", 60, "call my_func_name now"},
		{"cut", strings.Repeat("é", 70), 60, strings.Repeat("é", 59) + "…"},
	}
	for _, c := range cases {
		if got := swText(c.in, c.max); got != c.want {
			t.Errorf("%s: swText = %q, want %q", c.name, got, c.want)
		}
	}
	got := swText("👍🏽 ok "+strings.Repeat("x", 60), 10)
	if !utf8.ValidString(got) || utf8.RuneCountInString(got) != 10 || !strings.HasSuffix(got, "…") {
		t.Errorf("emoji cut = %q (%d runes)", got, utf8.RuneCountInString(got))
	}
	if want := string([]rune("👍🏽 ok xxxx")[:9]) + "…"; got != want {
		t.Errorf("emoji cut = %q, want %q", got, want)
	}
}

func TestSwBody(t *testing.T) {
	t.Parallel()
	if got, want := swBody("a\n\n\n\nb\nc", 600), "a\n\nb\nc"; got != want {
		t.Errorf("swBody = %q, want %q", got, want)
	}
	got := swBody(strings.Repeat("y", 700), swBodyMax)
	if utf8.RuneCountInString(got) != 600 || !strings.HasSuffix(got, "…") {
		t.Errorf("long body = %d runes", utf8.RuneCountInString(got))
	}
}

func TestSwUnix(t *testing.T) {
	t.Parallel()
	if got := swUnix("2026-12-01T10:00:00Z"); got != 1796119200 {
		t.Errorf("swUnix = %d", got)
	}
	if got := swUnix("2026-12-01T10:00:00.123456789Z"); got != 1796119200 {
		t.Errorf("swUnix nano = %d", got)
	}
	if got := swUnix(""); got != 0 {
		t.Errorf("swUnix empty = %d", got)
	}
}

func TestSwKind(t *testing.T) {
	t.Parallel()
	cases := [][3]string{
		{"pr", "ci_failed", "C"}, {"pr", "pr_comment", "P"}, {"jira", "x", "J"},
		{"slack", "x", "S"}, {"task", "task_created", "T"}, {"link", "x", "L"}, {"x", "y", "?"},
	}
	for _, c := range cases {
		if got := swKind(c[0], c[1]); got != c[2] {
			t.Errorf("swKind(%q,%q) = %q, want %q", c[0], c[1], got, c[2])
		}
	}
}

func TestSwEventRow(t *testing.T) {
	t.Parallel()
	slack := swEventRow(TimelineEvent{ResourceType: "slack", Unread: true, CanMarkUnread: true, Title: "hi"})
	if slack.CanMark {
		t.Error("slack row must not be markable")
	}
	if !slack.Unread || slack.Kind != "S" {
		t.Errorf("slack row = %+v", slack)
	}
	task := swEventRow(TimelineEvent{ResourceType: "task", ResourceID: "42", Type: "task_created"})
	if task.TaskID != 42 || task.Kind != "T" {
		t.Errorf("task row = %+v", task)
	}
	pr := swEventRow(TimelineEvent{ResourceType: "pr", ResourceID: "o/r#1", ResourceTitle: "My PR",
		Author: "ann", TypeLabel: "Comment", TS: "2026-12-01T10:00:00Z", CanMarkUnread: true})
	if pr.Title != "Comment" || pr.Sub != "My PR · ann" || pr.TS != 1796119200 || !pr.CanMark || pr.MarkTS != "2026-12-01T10:00:00Z" {
		t.Errorf("pr row = %+v", pr)
	}
	noAuthor := swEventRow(TimelineEvent{ResourceType: "pr", ResourceID: "o/r#1", Title: "t"})
	if noAuthor.Sub != "o/r#1" {
		t.Errorf("sub = %q", noAuthor.Sub)
	}
	noRes := swEventRow(TimelineEvent{ResourceType: "pr", Author: "ann", Title: "t"})
	if noRes.Sub != "ann" {
		t.Errorf("sub = %q", noRes.Sub)
	}
}
