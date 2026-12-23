# "My activity only" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "My activity only" switch that narrows the activity feeds to what the user did, combinable with every other filter.

**Architecture:** A `mine_only` timeline parameter filters on the server (SQL for the global feed and task events, the in-memory scan for a worktree's). The UI adds an in-memory, tab-wide `useMineOnly` value to `usePageFilters` and sends it wherever Humans only is sent.

**Tech Stack:** Go, SQLite, React, Mantine, TanStack Query, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-my-activity-only-design.md`

## Global Constraints

- Label, everywhere: `My activity only`. Placed directly after Humans only.
- Note with Unreads only: `Your own activity is never unread.`
- Mine is: watcher events whose `author_id` matches `self_identity` for the same source; task events with actor `user`.
- Not persisted: no localStorage. Shared by all feeds in the tab.
- Worktree cards and resource lists are never narrowed by it.
- New `internal/webui` tests call `t.Parallel()` first and use `testgit.Worktree`.
- No watcher library change.

## Review Focus

- A user whose matches are sparse behind many others' events: the first page is still full (Task 1).
- An account ID equal to the user's ID on a different source: not mine (Task 1).
- A source with no resolved ID, with authorless events present: nothing from it, and no error (Task 1).
- Switch left on while moving from the home page to a selected resource: the resource's feed is narrowed and the Filters button says so (Tasks 2 and 3).
- Paging a narrowed feed whose page boundary falls inside a same-second cluster: no event is skipped or repeated (Task 1).

---

### Task 1: `mine_only` on the server

**Files:**
- Modify: `internal/selfid/selfid.go`, `internal/tasks/feed.go`, `internal/webui/timeline.go`
- Test: `internal/tasks/feed_test.go`, `internal/webui/timeline_test.go`
- Docs: `docs/web-ui-architecture.md` (the two timeline endpoint rows and the "Timeline" section)

**Interfaces:**
- Produces: `selfid.MineSQL` (const, over a `watcher_events` row aliased `e`), `tasks.FeedQuery.UserActorOnly bool`, `TimelineQuery.MineOnly bool`, query parameter `mine_only=true` on `/api/timeline` and `/api/worktree-timeline`.

- [ ] **Step 1: Write the failing tests**

`TestFeedEventsUserActorOnly` (`feed_test.go`): one event each by `user`, `agent` and `system`; `FeedQuery{UserActorOnly: true}` returns only the user's, and with `Limit: 1` still returns it when it is the oldest.

`TestTimelineMineOnly` (`timeline_test.go`), shaped like `TestTimelineHumansOnly` and run over both scopes. `selfid.Set` github `42` and jira `acc-me`; no Slack ID. Events, oldest to newest, with `author_id` set by UPDATE:

| id | source / type | author_id |
|---|---|---|
| `gh-mine` | github `pr_comment` | `42` |
| `gh-other` | github `pr_comment` | `7` |
| `jira-same-id` | jira `jira_comment` | `42` |
| `jira-mine` | jira `jira_comment` | `acc-me` |
| `gh-noauthor` | github `ci_failed` | NULL |
| `slack-noauthor` | slack `slack_reply` | NULL |

```go
{"on", "&mine_only=true", []string{"jira-mine", "gh-mine"}},
{"with a source", "&mine_only=true&resource_types=pr", []string{"gh-mine"}},
{"with a category", "&mine_only=true&event_types=jira_comment", []string{"jira-mine"}},
{"with unread only", "&mine_only=true&unread_only=true", []string{}},
{"full page past others' events", "&mine_only=true&limit=2", []string{"jira-mine", "gh-mine"}},
```

(`limit=2` must replace the base query's limit, since the server reads the first value.)

`TestTimelineMineOnlyTasks`, both scopes: a task linked to the worktree with one `user`, one `agent` and one `system` event returns only the user's under `mine_only=true`, merged newest first with the user's watcher event.

`TestTimelineMineOnlyPagesSameSecond`, both scopes: three of the user's events and two of someone else's, all at one `ts`, plus one older event of the user's; paging with `limit=2` by `next_cursor` yields the user's four events, each once.

- [ ] **Step 2: Run them and see them fail**

Run: `go test ./internal/tasks/ -run UserActorOnly; go test -timeout 40m ./internal/webui/ -run TimelineMineOnly`
Expected: the tasks package fails to compile (unknown field); the webui tests fail with other people's events in the result.

- [ ] **Step 3: Implement**

- `MineSQL` is the `EXISTS` form; define `NotMineSQL` as `"NOT " + MineSQL` so the two cannot drift.
- `UserActorOnly` adds `e.actor = ?` with `ActorUser` in `FeedEvents`.
- Both handlers parse `mine_only`; both set `UserActorOnly` through a new `mineOnly` field on `taskFeedQuery`.
- Global: append `"AND " + selfid.MineSQL + " "` where `humansOnlyClause` is appended, so the same-second tie query gets it too.
- Worktree: `selfid.Load` once before the scan, only when `MineOnly`, returning its error; skip with `selfid.IsMine` beside the `humanEvent` check, before enrichment.

- [ ] **Step 4: Run them and see them pass**

Run: `go test ./internal/selfid/ ./internal/tasks/ ./internal/unread/ && go test -timeout 40m ./internal/webui/ -run 'Timeline|Unread|Notify'`
Expected: PASS

- [ ] **Step 5: Document `mine_only` in the architecture doc, then commit**

`git commit -m "feat(webui): mine_only narrows the timelines to the user's own events"`

### Task 2: The filter state and the feeds' requests

**Files:**
- Create: `ui/src/hooks/useMineOnly.ts`, `ui/src/hooks/useMineOnly.test.tsx`
- Modify: `ui/src/hooks/usePageFilters.ts`, `ui/src/lib/filterSummary.ts`, `ui/src/api/client.ts`, `ui/src/hooks/useTimeline.ts`, `ui/src/hooks/useWorktreeDetail.ts`, `ui/src/components/ActivityPanel.tsx` (its `useGlobalTimeline` call), `ui/src/components/filters/testFilters.ts`, the Vitest setup file
- Test: the existing test files beside these

**Interfaces:**
- Consumes: `mine_only=true`.
- Produces: `useMineOnly(): [boolean, (v: boolean) => void]`; `resetMineOnly(): void` for tests; `PageFilters.mineOnly: boolean` and `PageFilters.setMineOnly: (v: boolean) => void`; a trailing `mineOnly = false` parameter, after `resourceKeys`, on `api.globalTimeline`, `api.worktreeTimeline`, `useGlobalTimeline` and `useWorktreeTimeline`.

- [ ] **Step 1: Write the failing tests**

- `useMineOnly`: two mounted hooks see one change; after unmounting and remounting the value is kept; `localStorage` has no new key.
- `usePageFilters`: `setMineOnly(true)` gives `count` 1 and `active` true; `clear()` turns it off; `setType` leaves it on.
- `filterSummary`: `{ mineOnly: true }` → lead `My activity only`, more 0; `{ type: "jira", mineOnly: true }` → lead `My activity only`, more 0; `{ humansOnly: true, mineOnly: true }` → lead `Humans only`, more 1; `{ mineOnly: true, archived: true }` → lead `My activity only`, more 1.
- `client`: both timeline calls include `mine_only=true` when set and omit it when not.
- `useTimeline`: turning it on fetches again rather than reusing the unfiltered cache entry.

- [ ] **Step 2: Run them and see them fail**

Run: `cd ui && npx vitest run src/hooks src/lib/filterSummary.test.ts src/api/client.test.ts`
Expected: FAIL, `useMineOnly` not found

- [ ] **Step 3: Implement**

`useMineOnly` is a module variable with a listener set behind `useSyncExternalStore`. The query key element is `"mine-only"`, present only when on. Call `resetMineOnly()` in the global `afterEach`, so the value cannot leak between tests.

- [ ] **Step 4: Run them and see them pass**, with `npx tsc -b` clean

- [ ] **Step 5: Commit**

`git commit -m "feat(ui): the my-activity-only filter state reaches the feeds"`

### Task 3: The switch, on every feed

**Files:**
- Create: `ui/src/components/MineOnlyToggle.tsx`
- Modify: `ui/src/components/ActivityPanel.tsx`, `ui/src/components/filters/FiltersMenu.tsx`, `ui/src/components/ResourceDetailPane.tsx`, `ui/src/components/search/SearchSummary.tsx`, `ui/src/pages/WorktreeDetailPage.tsx`, `docs/web-ui-architecture.md`
- Test: `ActivityPanel.test.tsx`, `FiltersMenu.test.tsx`, `ResourceDetailPane.test.tsx`, `HomePage.test.tsx`, `WorktreeDetailPage.test.tsx`

**Interfaces:**
- Consumes: everything Task 2 produces.
- Produces: `MineOnlyToggle({ value, onChange })`; `SearchSummary` prop `note?: string`, a sentence shown before the "See everything" link.

- [ ] **Step 1: Write the failing tests**

- `ActivityPanel`: the switch `My activity only` follows `Humans only` in `activity-controls` with page filters, and in `activity-toggles` without.
- `FiltersMenu`: the switch is in the dropdown, including while a resource is selected, and calls `setMineOnly(true)`.
- `HomePage`: turning it on passes `true` as the timeline's last argument, shows `0 events match your filters.`, hides Mark all read, and keeps every worktree card; the clear link turns it off.
- `HomePage` and `WorktreeDetailPage`, with Unreads only on as well: the summary contains `Your own activity is never unread.`; it does not with either one alone.
- `ResourceDetailPane`: with it on, the feed is requested with `mineOnly` true, Mark all read is hidden, and the summary reads as filtered. With Unreads only too, the note shows.

- [ ] **Step 2: Run them and see them fail**

Run: `cd ui && npx vitest run src/components src/pages`
Expected: FAIL, no switch named `My activity only`

- [ ] **Step 3: Implement**

`MineOnlyToggle` wraps `Toggle` with tooltip `Show only what you said and did yourself`. In `ActivityPanel`, `mineOnly` joins `filtered` and `clearFilters`; in `ResourceDetailPane` it joins `narrowed`, `filtered` and the Mark all read condition. Each summary over a feed gets the note when Unreads only and `mineOnly` are both on.

- [ ] **Step 4: Update the docs**

"Filters" (the state list, the Activity row of the scope table, the closing sentence on the tab bar), "Mark all read", the `filtered` paragraph and "Activity toggles": the switch, what counts as mine, that it is not remembered, and that it never reaches the cards.

- [ ] **Step 5: Run everything**

Run: `make build && cd ui && npx vitest run && cd .. && go test -timeout 40m ./...`
Expected: PASS

- [ ] **Step 6: Check it in a browser**

Run the built binary on a spare port against a copy of the database, never the live server. Check the home tab bar at 1280px and at the narrowest width that still shows tabs side by side, /mini, and the dropdown on both pages. If the tab bar overflows, let the controls group wrap; do not shorten the label.

- [ ] **Step 7: Commit**

`git commit -m "feat(ui): a My activity only switch beside Humans only"`
