package webui

import (
	"strings"
	"testing"

	"github.com/mturley/worktree/internal/resources"
	"github.com/mturley/worktree/internal/selfid"
	"github.com/mturley/worktree/internal/tasks"
)

// mineEvent inserts a watcher event by an author; "" stores NULL.
func (f *taskFeed) mineEvent(t *testing.T, id, ts, source, typ, rtype, rid, authorID string) {
	t.Helper()
	insertEvent(t, f.s.DB, id, ts, source, typ, id, rtype, rid, "u")
	if authorID == "" {
		return
	}
	if _, err := f.s.DB.Exec(`UPDATE watcher_events SET author_id = ? WHERE id = ?`, authorID, id); err != nil {
		t.Fatal(err)
	}
}

// scopes are the two timelines mine_only narrows, which filter separately:
// the global one in SQL, the worktree one in an in-memory scan.
func (f *taskFeed) scopes() map[string]func(*testing.T, string) timelineResponse {
	return map[string]func(*testing.T, string) timelineResponse{"global": f.home, "worktree": f.worktree}
}

// TestTimelineMineOnly: only events whose author is the user's own account on
// that same source, whatever other filter is on.
func TestTimelineMineOnly(t *testing.T) {
	t.Parallel()
	f := taskFeedFixture(t)
	must(t, resources.Add(f.s.DB, f.wt, resources.Resource{Type: "jira", ID: "J-1", URL: "u2"}))
	must(t, resources.Add(f.s.DB, f.wt, resources.Resource{Type: "slack", ID: "C1:1.0", URL: "u3"}))
	// Slack's ID is unresolved.
	must(t, selfid.Set(f.s.DB, "github", "42"))
	must(t, selfid.Set(f.s.DB, "jira", "acc-me"))
	f.mineEvent(t, "gh-mine", tts(1), "github", "pr_comment", "pr", "o/r#1", "42")
	f.mineEvent(t, "gh-other", tts(2), "github", "pr_comment", "pr", "o/r#1", "7")
	f.mineEvent(t, "jira-same-id", tts(3), "jira", "jira_comment", "jira", "J-1", "42")
	f.mineEvent(t, "jira-mine", tts(4), "jira", "jira_comment", "jira", "J-1", "acc-me")
	f.mineEvent(t, "gh-noauthor", tts(5), "github", "ci_failed", "pr", "o/r#1", "")
	f.mineEvent(t, "slack-noauthor", tts(6), "slack", "slack_reply", "slack", "C1:1.0", "")
	// Everything on the PR after ts 0 is unread, so unread_only has rows to drop.
	if _, err := f.s.DB.Exec(`UPDATE resource_read_cursor SET last_read_ts = ? WHERE resource_type = 'pr' AND resource_id = 'o/r#1'`, tts(0)); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct{ name, query, want string }{
		{"off", "limit=50", "slack-noauthor,gh-noauthor,jira-mine,jira-same-id,gh-other,gh-mine"},
		{"on", "limit=50&mine_only=true", "jira-mine,gh-mine"},
		{"with a source", "limit=50&mine_only=true&resource_types=pr", "gh-mine"},
		{"with a category", "limit=50&mine_only=true&event_types=jira_comment", "jira-mine"},
		{"with humans only", "limit=50&mine_only=true&humans_only=true", "jira-mine,gh-mine"},
		{"with one resource", "limit=50&mine_only=true&resource_type=pr&resource_id=o%2Fr%231", "gh-mine"},
		{"unread only alone", "limit=50&unread_only=true", "gh-noauthor,gh-other"},
		{"with unread only", "limit=50&mine_only=true&unread_only=true", ""},
		{"a full page past others' events", "limit=2&mine_only=true", "jira-mine,gh-mine"},
	} {
		for scope, get := range f.scopes() {
			if scope == "global" && tc.name == "with one resource" {
				continue // only the worktree endpoint takes a single resource
			}
			t.Run(scope+": "+tc.name, func(t *testing.T) {
				if got := joinIDs(get(t, tc.query).Events); got != tc.want {
					t.Fatalf("got %q, want %q", got, tc.want)
				}
			})
		}
	}
}

// TestTimelineMineOnlyTasks: a task event is the user's when the user is its
// actor, not an agent and not worktree itself.
func TestTimelineMineOnlyTasks(t *testing.T) {
	t.Parallel()
	f := taskFeedFixture(t)
	must(t, selfid.Set(f.s.DB, "github", "42"))
	mine := insertTaskEvent(t, f.s.DB, f.alpha.ID, tts(1), tasks.EventTaskCreated, tasks.ActorUser, "")
	f.mineEvent(t, "gh-mine", tts(2), "github", "pr_comment", "pr", "o/r#1", "42")
	insertTaskEvent(t, f.s.DB, f.alpha.ID, tts(3), tasks.EventTaskCreated, tasks.ActorAgent, "")
	insertTaskEvent(t, f.s.DB, f.alpha.ID, tts(4), tasks.EventTaskCreated, tasks.ActorSystem, "")
	for scope, get := range f.scopes() {
		for _, limit := range []string{"50", "2"} {
			if got, want := joinIDs(get(t, "mine_only=true&limit="+limit).Events), "gh-mine,"+mine; got != want {
				t.Errorf("%s limit=%s: got %q, want %q", scope, limit, got, want)
			}
		}
		if got := joinIDs(get(t, "limit=50&mine_only=true&resource_types=task").Events); got != mine {
			t.Errorf("%s tasks only: got %q, want %q", scope, got, mine)
		}
	}
}

// TestTimelineMineOnlyPagesSameSecond: a page boundary inside a same-second
// cluster neither skips nor repeats the user's events, and the rest of the
// cluster is filtered as the page is.
func TestTimelineMineOnlyPagesSameSecond(t *testing.T) {
	t.Parallel()
	f := taskFeedFixture(t)
	must(t, selfid.Set(f.s.DB, "github", "42"))
	f.mineEvent(t, "old", tts(1), "github", "pr_comment", "pr", "o/r#1", "42")
	for _, id := range []string{"a", "b", "c"} {
		f.mineEvent(t, id, tts(5), "github", "pr_comment", "pr", "o/r#1", "42")
	}
	for _, id := range []string{"x", "y"} {
		f.mineEvent(t, id, tts(5), "github", "pr_comment", "pr", "o/r#1", "7")
	}
	for scope, get := range f.scopes() {
		got := pageAll(t, get, 2, "&mine_only=true")
		assertSameIDs(t, scope+" "+strings.Join(got, ","), got, []string{"a", "b", "c", "old"})
	}
}
