package webui

import (
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"testing"

	wdb "github.com/mturley/worktree/internal/db"
	"github.com/mturley/worktree/internal/registry"
	"github.com/mturley/worktree/internal/resources"
	"github.com/mturley/worktree/internal/tasks"
	"github.com/mturley/worktree/internal/testgit"
)

func TestSwTypeFiltersMatchTheWebUI(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile("../../ui/src/lib/eventTypeFilter.ts")
	if err != nil {
		t.Fatal(err)
	}
	src := string(raw)
	start := regexp.MustCompile(`EVENT_CATEGORIES[^=]*=\s*\{`).FindStringIndex(src)
	if start == nil {
		t.Fatal("EVENT_CATEGORIES not found")
	}
	body := src[start[1]:]
	groupRe := regexp.MustCompile(`(?m)^\s*(pr|jira|slack|task):\s*\[`)
	entryRe := regexp.MustCompile(`\{\s*key:\s*"([^"]+)",\s*label:\s*"([^"]+)",\s*types:\s*\[([^\]]*)\]\s*,?\s*\}`)
	quoted := regexp.MustCompile(`"([^"]+)"`)

	locs := groupRe.FindAllStringSubmatchIndex(body, -1)
	want := map[string]swTypeItem{}
	for i, loc := range locs {
		source := body[loc[2]:loc[3]]
		end := len(body)
		if i+1 < len(locs) {
			end = locs[i+1][0]
		}
		for _, m := range entryRe.FindAllStringSubmatch(body[loc[1]:end], -1) {
			var types []string
			for _, q := range quoted.FindAllStringSubmatch(m[3], -1) {
				types = append(types, q[1])
			}
			want[source+"."+m[1]] = swTypeItem{Key: source + "." + m[1], Label: m[2], Types: types}
		}
	}
	if len(want) == 0 {
		t.Fatal("parsed no categories from eventTypeFilter.ts")
	}
	got := map[string]swTypeItem{}
	for _, g := range swTypeFilters {
		for _, it := range g.Items {
			got[it.Key] = it
		}
	}
	for k, w := range want {
		if g, ok := got[k]; !ok || g.Label != w.Label || !reflect.DeepEqual(g.Types, w.Types) {
			t.Errorf("keep swTypeFilters in step with EVENT_CATEGORIES: %s is %+v there, %+v here", k, w, g)
		}
	}
	for k := range got {
		if _, ok := want[k]; !ok {
			t.Errorf("keep swTypeFilters in step with EVENT_CATEGORIES: extra item %s", k)
		}
	}
}

func TestSwEventTypes(t *testing.T) {
	t.Parallel()
	got, err := swEventTypes([]string{"pr.ci", "jira.status"})
	if err != nil || !reflect.DeepEqual(got, []string{"ci_*", "jira_status_change"}) {
		t.Fatalf("got %v, %v", got, err)
	}
	if _, err := swEventTypes([]string{"nope"}); err == nil {
		t.Fatal("unknown key must be an error")
	}
}

func TestSmartwatchHomeCounts(t *testing.T) {
	t.Parallel()
	conn, err := wdb.OpenAt(filepath.Join(t.TempDir(), "w.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	wt := testgit.Worktree(t)
	registry.Register(conn, registry.Entry{Path: wt, Repo: "r", RepoRoot: wt, Branch: "b", CreatedAt: "2026-08-13T00:00:00Z"})
	resources.Add(conn, wt, resources.Resource{Type: "pr", ID: "o/r#1", URL: "u1"})
	resources.Add(conn, wt, resources.Resource{Type: "pr", ID: "o/r#2", URL: "u2"})
	insertEvent(t, conn, "e1", "2099-01-01T00:00:00Z", "github", "pr_comment", "c", "pr", "o/r#1", "u1")

	if _, err := tasks.Create(conn, webUser, tasks.NewTask{Title: "open"}); err != nil {
		t.Fatal(err)
	}
	done, err := tasks.Create(conn, webUser, tasks.NewTask{Title: "done"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.SetState(conn, webUser, done.ID, tasks.StateDone); err != nil {
		t.Fatal(err)
	}

	s := &Server{DB: conn, cmuxAvailable: func() bool { return false }}
	home, err := s.SmartwatchHome()
	if err != nil {
		t.Fatal(err)
	}
	if home.Resources.Count != 2 || home.Resources.Unread != 1 {
		t.Errorf("resources %+v; want {2 1}", home.Resources)
	}
	if home.Tasks.Open != 1 {
		t.Errorf("tasks %+v; want open 1", home.Tasks)
	}
	if home.Cmux || home.APIVersion != 1 || len(home.TypeFilters) != 3 {
		t.Errorf("home %+v", home)
	}
}
