# Filters Dropdown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the web UI's three separate filter areas with one Filters dropdown per page, beside the search bar, over one shared filter state, and make the resource subfilters narrow worktrees and activity as well as resource lists.

**Architecture:** One page-level hook (`usePageFilters`) owns the type, resource subfilters and event categories; three components render it (`ResourceTypeFilter` in three places, `FiltersMenu` in the dropdown, `FiltersBar` in each page header). The resource subfilters reach the paginated, server-filtered activity feed by the client computing which resources match and sending their keys as a new `resources=` parameter on both timeline endpoints.

**Tech Stack:** Go (`internal/webui`, `modernc.org/sqlite`), React + Mantine + TanStack Query + Vitest/Testing Library (`ui/`).

**Spec:** `docs/superpowers/specs/2026-12-18-filters-dropdown-design.md`

## Global Constraints

- Every activity-feed filter is **server-side**; never filter fetched pages client-side (`TIMELINE_PAGE_SIZE` is 50).
- The six type values are **one single-select**: `pr`, `jira`, `slack`, `task`, `mine`, `link`, or none.
- Scope per value — `pr`/`jira`/`slack`: worktree cards + feed + resource lists; `task`: feed only; `mine`/`link`: resource lists only.
- Setting the type clears both `resourceSub` and `eventCats`.
- `link` must never be sent as `resource_types` (`parseResourceTypes` rejects it); `mine` and `link` must never reach `filterWorktreeBySources`' type comparison.
- Unreads only never counts toward the dropdown's label or its `+N`.
- Clear filters clears everything in the dropdown, Include archived included.
- Include archived does not exist on the detail page.
- New top-level tests in `internal/webui` call `t.Parallel()` first unless they `t.Setenv`/`t.Chdir` or assign a package global; git fixtures come from `testgit` (see `.claude/CLAUDE.md`).
- `go test -timeout 40m ./internal/webui/`.
- Every new CLI command — none here — would need `cmd/agent_help_test.go` classification; this change adds none.

## Review Focus

1. **A subfilter that matches no resource must show an empty feed, not every event.** An empty `resources=` value is indistinguishable from an absent one server-side, so the client must not send one: the feed query is disabled and renders empty. (Task 4, Task 8.)
2. **Ids containing `/`, `#` and `:` must round-trip the parameter** — `o/r#1` and Slack's `C1:123` — or the filter silently matches nothing. (Task 1.)
3. **Toggling Include archived with a subfilter on must bring archived matches in**, returning the feed to loading until the archived query lands. (Task 8.)
4. **Switching type must clear both subfilter groups**, so a PR state cannot narrow a Jira selection to nothing. (Task 4.)
5. **A type filter that excludes the selected resource on the detail page must not deselect it or crash** — the stale-selection effect already guards this and must keep doing so. (Task 9.)

---

### Task 1: `resources=` key filter on both timeline endpoints

**Files:**
- Modify: `internal/webui/timeline.go` (add `parseResourceKeys`, `TimelineQuery.ResourceKeys`, the clause in `globalTimeline` and `worktreeTimeline`, and both handlers)
- Test: `internal/webui/timeline_test.go`

**Interfaces:**
- Produces: `TimelineQuery.ResourceKeys []string` — canonical decoded `"<type>:<id>"` strings; empty means no filter. `parseResourceKeys(r *http.Request) []string`.

- [ ] **Step 1: Write the failing tests** in `internal/webui/timeline_test.go`, in the existing table style beside the `resource_types` cases, against the same fixture (`s1` slack, `j1` jira, `p1` pr):

```go
{"global: one key", "/api/timeline?archived=false&limit=50&resources=pr:" + url.QueryEscape("o/r#1"), []string{"p1"}},
{"global: two keys", "/api/timeline?archived=false&limit=50&resources=pr:" + url.QueryEscape("o/r#1") + ",jira:J-1", []string{"j1", "p1"}},
{"global: repeated params", "/api/timeline?archived=false&limit=50&resources=jira:J-1&resources=pr:" + url.QueryEscape("o/r#1"), []string{"j1", "p1"}},
{"global: slack id keeps its own colon", "/api/timeline?archived=false&limit=50&resources=slack:" + url.QueryEscape("C1:123.45"), []string{"s1"}},
{"global: unknown key matches nothing", "/api/timeline?archived=false&limit=50&resources=pr:nope", []string{}},
{"global: malformed entry is dropped, others kept", "/api/timeline?archived=false&limit=50&resources=nocolon,jira:J-1", []string{"j1"}},
{"global: with resource_types, both narrow", "/api/timeline?archived=false&limit=50&resource_types=jira&resources=pr:" + url.QueryEscape("o/r#1"), []string{}},
{"worktree: one key", wtQ + "&limit=50&resources=jira:J-1", []string{"j1"}},
```

- [ ] **Step 2: Run them to verify they fail**

Run: `go test -run TestTimeline -timeout 40m ./internal/webui/`
Expected: FAIL — the key parameter is ignored, so each case returns the unfiltered set.

- [ ] **Step 3: Implement `parseResourceKeys(r *http.Request) []string` in `internal/webui/timeline.go`**

Modelled on `parseResourceTypes` directly above it: read every `resources` value, split on `,`, split each entry on the **first** colon only (a Slack id is itself `channel:ts`), `url.QueryUnescape` the id, drop entries with an empty type or id, dedupe, and return `type + ":" + id`. Unlike `parseResourceTypes` the type is not checked against a known set — an unknown type simply matches no row, which is the honest answer for a key filter.

- [ ] **Step 4: Add `ResourceKeys []string` to `TimelineQuery`** (documented as "exact `type:id` keys; empty = all"), wire `parseResourceKeys(r)` into both handlers, and add the clause to `globalTimeline` and `worktreeTimeline` beside the existing resource-type clause:

```sql
AND (er.resource_type || ':' || er.resource_id) IN (?, ?, …)
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `go test -run TestTimeline -timeout 40m ./internal/webui/`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add internal/webui/timeline.go internal/webui/timeline_test.go
git commit -m "feat(webui): filter the timeline by exact resource keys"
```

---

### Task 2: `mine` on the worktree's own resources

**Files:**
- Modify: `internal/webui/resources_api.go` (move `Mine` onto `resourceDTO`), `internal/webui/all_resources_api.go` (drop its own `Mine` field, keep `isMine`), `ui/src/api/types.ts`
- Test: `internal/webui/resources_api_test.go`

**Interfaces:**
- Produces: `resourceDTO.Mine bool \`json:"mine,omitempty"\``, set by both `WorktreeResources` and `AllResources`. `ResourceDTO.mine?: boolean` in `types.ts`.

- [ ] **Step 1: Write the failing test** `TestWorktreeResourcesMine` in `internal/webui/resources_api_test.go` (`t.Parallel()` first): a worktree following a PR whose `authorID` is the stored GitHub self id and a PR by somebody else; assert `GET /api/worktree-resources` returns `mine: true` for the first and omits it for the second. Follow the existing selfid seeding in `all_resources_api_test.go`.

- [ ] **Step 2: Run it to verify it fails**

Run: `go test -run TestWorktreeResourcesMine -timeout 40m ./internal/webui/`
Expected: FAIL — the field does not exist on the response.

- [ ] **Step 3: Move `Mine` from `allResourceDTO` to `resourceDTO`** and populate it in `WorktreeResources` with the existing `isMine(dto, self)` after a `selfid.Load(s.DB)`, logging and continuing on error exactly as `AllResources` does. `allResourceDTO` keeps `Archived` and `LastFollowedBy` and inherits `Mine`.

- [ ] **Step 4: Run the Go tests**

Run: `go test -timeout 40m ./internal/webui/`
Expected: PASS (including the existing all-resources `mine` tests, which must be unaffected)

- [ ] **Step 5: Add `mine?: boolean` to `ResourceDTO` in `ui/src/api/types.ts`** and remove it from `AllResourceDTO` if it is declared there separately.

- [ ] **Step 6: Commit**

```bash
git add internal/webui/resources_api.go internal/webui/all_resources_api.go internal/webui/resources_api_test.go ui/src/api/types.ts
git commit -m "feat(webui): report mine on a worktree's own resources"
```

---

### Task 3: Split the resource filter predicate

**Files:**
- Modify: `ui/src/lib/resourceListFilter.ts`
- Test: `ui/src/lib/resourceListFilter.test.ts`

**Interfaces:**
- Produces: `ResourceFilter` **without** its `type` field; `matchesSubFilter(r: AllResourceDTO | ResourceDTO, type: string | null, f: ResourceFilter): boolean` — the type and subfilter half only; `matchesFilter(r, type, f, unreadOnly)` keeps today's meaning by wrapping it.
- Consumes: nothing.

- [ ] **Step 1: Write the failing tests** in `ui/src/lib/resourceListFilter.test.ts`:

```ts
it("matchesSubFilter ignores unread state", () => { /* a read, Open PR with prStates ["OPEN"] → true */ })
it("matchesSubFilter with no type matches everything", () => { /* type null → true for every resource */ })
it("matchesSubFilter honours MINE_TYPE across pr and jira", () => { /* mine PR true, other's PR false, slack false */ })
it("matchesFilter still excludes read resources when unreadOnly", () => { /* same Open PR, unreadOnly → false */ })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd ui && npx vitest run src/lib/resourceListFilter.test.ts`
Expected: FAIL — `matchesSubFilter` is not exported; `matchesFilter`'s signature takes the type on the filter.

- [ ] **Step 3: Implement the split in `ui/src/lib/resourceListFilter.ts`**

`ResourceFilter` drops `type`; `EMPTY_FILTER` drops it too. `matchesSubFilter(r, type, f)` is today's `matchesFilter` body with the type taken as a parameter and the `unreadOnly` line removed. `matchesFilter(r, type, f, unreadOnly)` is `(!unreadOnly || hasUnread(r)) && matchesSubFilter(r, type, f)`.

- [ ] **Step 4: Run the test file and the type check**

Run: `cd ui && npx vitest run src/lib/resourceListFilter.test.ts && npx tsc --noEmit`
Expected: tests PASS, `tsc` clean. To keep it clean, `useResourcesView` takes `(unreadOnly, terms, type, sub)` in this task and holds no filter state of its own; `MiniPage` and `ResourcesPanel` pass `null`/`EMPTY_FILTER` for now, and Tasks 8 and 9 hand them the shared state.

- [ ] **Step 5: Commit**

```bash
git add ui/src/lib/resourceListFilter.ts ui/src/lib/resourceListFilter.test.ts ui/src/hooks/useResourcesView.ts ui/src/pages/MiniPage.tsx
git commit -m "refactor(ui): split the resource subfilter predicate from unread"
```

---

### Task 4: `usePageFilters` — the one shared filter state

**Files:**
- Create: `ui/src/hooks/usePageFilters.ts`, `ui/src/lib/pageFilters.ts`
- Test: `ui/src/hooks/usePageFilters.test.tsx`, `ui/src/lib/pageFilters.test.ts`

**Interfaces:**
- Consumes: `matchesSubFilter`, `ResourceFilter`, `EMPTY_FILTER` (Task 3); `eventTypesFor` (`lib/eventTypeFilter.ts`); `useHumansOnly`; `useHomeArchived`.
- Produces:

```ts
export const FILTER_TYPES = ["pr", "jira", "slack", "task", "mine", "link"] as const
/** Which panes a type value reaches. */
export function scopeOf(type: string | null): { cards: boolean; feed: boolean; resources: boolean }
export interface PageFilters {
  type: string | null
  setType: (t: string | null) => void      // clears sub and cats
  sub: ResourceFilter
  setSub: (f: ResourceFilter) => void
  cats: string[]
  setCats: (c: string[]) => void
  humansOnly: boolean
  setHumansOnly: (v: boolean) => void
  archived: boolean                         // always false when the page passes none
  setArchived: (v: boolean) => void
  /** `resource_types` for the feed: [] unless the type reaches the feed. */
  feedTypes: string[]
  /** `event_types` for the feed. */
  eventTypes: string[]
  /** Whether a resource subfilter group is non-empty. */
  subActive: boolean
  /** Anything in the dropdown is on. */
  active: boolean
  /** How many are on, for the label's +N. */
  count: number
  clear: () => void
}
export function usePageFilters(opts?: { archived?: [boolean, (v: boolean) => void] }): PageFilters
```

- [ ] **Step 1: Write the failing tests**

`ui/src/lib/pageFilters.test.ts`:

```ts
it("scopeOf: brand types reach all three panes", () => { /* pr/jira/slack → cards+feed+resources */ })
it("scopeOf: task reaches the feed only", () => { /* { cards:false, feed:true, resources:false } */ })
it("scopeOf: mine and link reach resource lists only", () => { /* feed false */ })
it("scopeOf: no type reaches everything", () => { /* all true */ })
```

`ui/src/hooks/usePageFilters.test.tsx` (renderHook):

```tsx
it("setType clears the resource subfilters and the event categories", () => { /* set sub+cats, then setType("jira") → EMPTY_FILTER, [] */ })
it("feedTypes is empty for mine and link", () => { /* setType("link") → feedTypes [] */ })
it("feedTypes is [type] for pr and task", () => {})
it("count ignores Unreads only and counts Humans only and Include archived", () => {})
it("clear resets the type, subfilters, categories, Humans only and Include archived", () => {})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd ui && npx vitest run src/lib/pageFilters.test.ts src/hooks/usePageFilters.test.tsx`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement `ui/src/lib/pageFilters.ts`** with `FILTER_TYPES` and `scopeOf` per the Global Constraints table.

- [ ] **Step 4: Implement `usePageFilters` in `ui/src/hooks/usePageFilters.ts`**

`type`, `sub` and `cats` are `useState`; `setType` resets the other two. `humansOnly` is `useHumansOnly()`, `archived` is `opts.archived` or a constant `[false, () => {}]` pair. `feedTypes` is `scopeOf(type).feed && type ? [type] : []`; `eventTypes` is `eventTypesFor(type ? [type] : [], cats)`. `subActive` is whether any group in `sub` is non-empty (`mine` included). `count` sums: a selected type, each non-empty subfilter value, each selected category, Humans only, Include archived.

- [ ] **Step 5: Add `matchingKeys` to the hook**

```ts
/** The `resources=` keys, or null when no key filter applies. `[]` means "no resource matches", which must show an empty feed — never an absent filter. */
export function matchingKeys(
  resources: (AllResourceDTO | ResourceDTO)[] | undefined,
  f: Pick<PageFilters, "type" | "sub" | "subActive">,
): string[] | null
```

Returns `null` unless `subActive` and `scopeOf(type).feed`; otherwise the sorted `serializeResourceKey`-style `type:id` of every resource passing `matchesSubFilter`. Returns `null` (not `[]`) while `resources` is `undefined`, so a page can tell "not loaded yet" from "nothing matches" — the caller holds the feed in that case (Tasks 8 and 9).

Tests for it, in the same file:

```ts
it("matchingKeys returns null with no subfilter on", () => {})
it("matchingKeys returns null while the resources are still loading", () => {})
it("matchingKeys returns [] when a subfilter matches nothing", () => {})
it("matchingKeys percent-encodes ids with / # and :", () => { /* pr:o%2Fr%231, slack:C1%3A123.45 */ })
```

- [ ] **Step 6: Run the tests**

Run: `cd ui && npx vitest run src/lib/pageFilters.test.ts src/hooks/usePageFilters.test.tsx`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add ui/src/lib/pageFilters.ts ui/src/lib/pageFilters.test.ts ui/src/hooks/usePageFilters.ts ui/src/hooks/usePageFilters.test.tsx
git commit -m "feat(ui): one shared page filter state"
```

---

### Task 5: The dropdown's summary label

**Files:**
- Create: `ui/src/lib/filterSummary.ts`
- Test: `ui/src/lib/filterSummary.test.ts`

**Interfaces:**
- Consumes: `PageFilters` (Task 4).
- Produces: `filterSummary(f: PageFilters, data: { jiraStatuses?: string[]; slackChannels?: string[] }): { type: string | null; lead: string | null; more: number }` — the type whose icon leads, the first active filter's label, and the `+N`.

- [ ] **Step 1: Write the failing table-driven test** in `ui/src/lib/filterSummary.test.ts`, one case per row of the spec's label table:

| state | expected |
|---|---|
| nothing on | `{ type: null, lead: null, more: 0 }` |
| GitHub | `{ type: "pr", lead: null, more: 0 }` |
| GitHub + Open | `{ type: "pr", lead: "Open", more: 0 }` |
| GitHub + Open + Merged | `{ type: "pr", lead: "Open", more: 1 }` |
| GitHub + Open + Comments + Humans only | `{ type: "pr", lead: "Open", more: 2 }` |
| Jira + In Progress | `{ type: "jira", lead: "In Progress", more: 0 }` |
| Tasks + Blockers | `{ type: "task", lead: "Blockers", more: 0 }` |
| no type, Humans only | `{ type: null, lead: "Humans only", more: 0 }` |
| no type, Humans only + Archived | `{ type: null, lead: "Humans only", more: 1 }` |
| no type, My stuff | `{ type: "mine", lead: "My stuff", more: 0 }` |

Plus: `it("never counts Unreads only", …)`.

- [ ] **Step 2: Run it to verify it fails**

Run: `cd ui && npx vitest run src/lib/filterSummary.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `filterSummary`**

Order of preference for `lead`: the selected type's first active resource subfilter value, then its first active event category, then Humans only, then Include archived. `more` is `count` minus the type itself (which the icon carries) minus the lead. With `mine`/`link` the value's own label is the lead and the icon is its own. Category and PR-state labels come from `EVENT_CATEGORIES` and `PR_STATES`/`PR_CONDITIONS`; Jira statuses and Slack channels are passed in because they come from the data.

- [ ] **Step 4: Run the test**

Run: `cd ui && npx vitest run src/lib/filterSummary.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add ui/src/lib/filterSummary.ts ui/src/lib/filterSummary.test.ts
git commit -m "feat(ui): summarise the active filters for the dropdown's label"
```

---

### Task 6: `ResourceTypeFilter`, rendered in three places

**Files:**
- Create: `ui/src/components/filters/ResourceTypeFilter.tsx`
- Delete: `ui/src/components/SourceFilter.tsx`, `ui/src/components/SourceFilter.test.tsx`
- Create: `ui/src/components/filters/ResourceTypeFilter.test.tsx`

**Interfaces:**
- Consumes: `PageFilters` (Task 4); `useWatchers`, `useNow`, `WatcherErrorMark`, the brand marks and `Toggle` as `SourceFilter` and `ResourcesPanel` use them today.
- Produces:

```tsx
export function ResourceTypeFilter(props: {
  value: string | null
  onChange: (t: string | null) => void
  /** Show each source's "(3m ago)" and its error mark. Activity list only. */
  showStatus?: boolean
  /** Extra single-select values rendered after the three: "task", or "mine" and "link". */
  extra?: string[]
  /** Hide "link" unless some resource has that type (the Resources tab's rule). */
  hideLink?: boolean
}): JSX.Element
```

- [ ] **Step 1: Write the failing tests** in `ui/src/components/filters/ResourceTypeFilter.test.tsx`:

```tsx
it("is single-select: picking Jira clears GitHub", () => {})
it("clicking the active button clears to no type", () => {})
it("shows the freshness parenthetical only with showStatus", () => {})
it("renders the extra values after the three brand buttons", () => { /* extra: ["mine","link"] */ })
it("omits Links when hideLink", () => {})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd ui && npx vitest run src/components/filters/ResourceTypeFilter.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `ResourceTypeFilter`** by merging `SourceFilter`'s buttons and watcher status with `ResourcesPanel`'s `TYPES` table and its `Toggle`, over a single nullable value. Move `ResourcesPanel`'s local `Toggle` to `ui/src/components/filters/Toggle.tsx` so both this and `FiltersMenu` use it (the existing top-level `Toggle.tsx` is the switch, not the button — do not conflate them).

- [ ] **Step 4: Run the tests**

Run: `cd ui && npx vitest run src/components/filters/`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/filters ui/src/components/SourceFilter.tsx ui/src/components/SourceFilter.test.tsx
git commit -m "feat(ui): one resource type filter for all three places"
```

---

### Task 7: `FiltersMenu` and `FiltersBar`

**Files:**
- Create: `ui/src/components/filters/FiltersMenu.tsx`, `ui/src/components/filters/FiltersBar.tsx`
- Test: `ui/src/components/filters/FiltersMenu.test.tsx`, `ui/src/components/filters/FiltersBar.test.tsx`

**Interfaces:**
- Consumes: `PageFilters` (4), `filterSummary` (5), `ResourceTypeFilter` (6), `EventTypeFilter`, `SubFilters` (lifted out of `ResourcesPanel`), `HumansOnlyToggle`, `ArchivedToggle`, `UnreadOnlyToggle`, `SeeEverythingLink`.
- Produces:

```tsx
export function FiltersMenu(props: {
  filters: PageFilters
  all: (AllResourceDTO | ResourceDTO)[]   // for the data-derived subfilters
  /** Include archived applies (home page only). */
  canArchive?: boolean
  /** A resource is selected, so the event-category row reaches nothing. */
  resourceSelected?: boolean
}): JSX.Element

export function FiltersBar(props: {
  filters: PageFilters
  all: (AllResourceDTO | ResourceDTO)[]
  unreadOnly: boolean
  setUnreadOnly: (v: boolean) => void
  hasUnread: boolean
  canArchive?: boolean
  resourceSelected?: boolean
}): JSX.Element
```

`FiltersBar` is Unreads only · the Filters button + menu · `SeeEverythingLink` (only while `filters.active`), in a `Group` with `wrap="wrap"`, so both pages get the same order and the same narrow-viewport wrapping.

- [ ] **Step 1: Write the failing tests**

`FiltersMenu.test.tsx`:

```tsx
it("heads three sections", () => { /* "Worktrees, activity and resources", "Activity", "Resources" */ })
it("prefixes the resource subfilters 'GitHub PRs:' and the event categories 'GitHub events:'", () => {})
it("omits Include archived without canArchive", () => {})
it("hides the event-category row while a resource is selected", () => { /* resourceSelected → no event-type-filter */ })
it("keeps Humans only and the subfilters while a resource is selected", () => {})
it("the footer's Clear filters clears without closing the panel", () => {})
```

`FiltersBar.test.tsx`:

```tsx
it("orders Unreads only, then Filters, then the clear link", () => {})
it("shows the clear link only while filters are on", () => {})
it("labels the button 'Filters' with nothing on and the summary with filters on", () => { /* "Open", "+2" */ })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd ui && npx vitest run src/components/filters/`
Expected: FAIL — modules not found.

- [ ] **Step 3: Lift `SubFilters` out of `ResourcesPanel.tsx`** into `ui/src/components/filters/SubFilters.tsx` unchanged except for taking the type as a parameter and a `prefix` label, so both the menu and the Resources tab render it.

- [ ] **Step 4: Implement `FiltersMenu`** as a Mantine `Popover` (not `Menu`: the content is buttons and switches, not menu items), three `Stack` sections separated by `Divider`, each with its small uppercase heading, and a footer row carrying `SeeEverythingLink`. Prefix map: `{ pr: ["GitHub PRs:", "GitHub events:"], jira: ["Jira issues:", "Jira events:"], slack: ["Slack channels:", ""], task: ["", "Tasks:"] }`.

- [ ] **Step 5: Implement `FiltersBar`** with the button's label from `filterSummary` — the type's icon, the lead, and a `+N` badge — and `variant="light"` while `filters.active`.

- [ ] **Step 6: Run the tests**

Run: `cd ui && npx vitest run src/components/filters/`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add ui/src/components/filters ui/src/components/ResourcesPanel.tsx
git commit -m "feat(ui): the Filters dropdown and its header bar"
```

---

### Task 8: Home page

**Files:**
- Modify: `ui/src/pages/HomePage.tsx`, `ui/src/components/HomeHeader.tsx`, `ui/src/components/ActivityPanel.tsx`, `ui/src/components/ResourcesPanel.tsx`, `ui/src/hooks/useResourcesView.ts`, `ui/src/hooks/useActivityFilter.ts` (deleted), `ui/src/hooks/useTimeline.ts`, `ui/src/api/client.ts`, `ui/src/lib/sourceFilter.ts`
- Delete: `ui/src/components/FilterHint.tsx`
- Test: `ui/src/pages/HomePage.test.tsx`, `ui/src/components/ActivityPanel.test.tsx`, `ui/src/lib/sourceFilter.test.ts`

**Interfaces:**
- Consumes: `usePageFilters`, `matchingKeys` (4), `FiltersBar` (7).
- Produces: `api.globalTimeline(..., resourceKeys?: string[])` and the matching `useGlobalTimeline` argument, with the sorted keys in the query key; `filterWorktreeBySources(w, type, keys)`.

- [ ] **Step 1: Write the failing tests**

`ui/src/lib/sourceFilter.test.ts`:

```ts
it("filterWorktreeBySources keeps only resources whose key is in the set", () => {})
it("filterWorktreeBySources ignores the key set when it is null", () => {})
it("filterWorktreeBySources drops no card for task, mine or link", () => {})
```

`ui/src/pages/HomePage.test.tsx`:

```tsx
it("puts Unreads only and Filters in the header, not the activity list", () => {})
it("shows no 'Filter ?' hint over the worktree list", () => {})
it("sends the matching resource keys to the timeline when a PR state is picked", () => { /* assert api.globalTimeline's resourceKeys */ })
it("shows an empty feed, not every event, when a subfilter matches nothing", () => { /* no globalTimeline call; feed renders empty, not loading */ })
it("holds the feed loading until the resources query lands when a subfilter is on", () => {})
it("includes archived resources in the key set once Include archived is on", () => {})
it("narrows the worktree cards by the subfilter too", () => {})
```

`ui/src/components/ActivityPanel.test.tsx`: the toggles row is gone and Humans only / Include archived render in the tab bar.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd ui && npx vitest run src/pages/HomePage.test.tsx src/lib/sourceFilter.test.ts src/components/ActivityPanel.test.tsx`
Expected: FAIL

- [ ] **Step 3: Add the `resources` parameter to the client and the feed hooks**

`api.globalTimeline` and `api.worktreeTimeline` take a trailing `resourceKeys?: string[]` and set `resources` only when non-empty; `useGlobalTimeline` and `useWorktreeTimeline` take it too and include the sorted join in their query key, and set `enabled: false` when it is an empty array (so "nothing matches" fetches nothing).

- [ ] **Step 4: Widen `filterWorktreeBySources(w, type, keys)`** in `ui/src/lib/sourceFilter.ts` to take the nullable key set and keep only resources whose `type:id` is in it, alongside today's type rule. `resourceSources` drops `mine` and `link` as it already drops `task`.

- [ ] **Step 5: Rewire `HomePage`**

`usePageFilters({ archived: [archived, setArchived] })` replaces `useActivityFilter` and `useResourcesView`'s own filter; `useActivityFilter.ts` is deleted. The key set is `matchingKeys([...allResources.data ?? [], ...(archived ? archivedResources.data ?? [] : [])], filters)`, held at `null` until those queries have resolved. `HomeHeader` takes a `filters` slot rendered after the search bar and renders `FiltersBar`. `ActivityPanel` loses its `ActivityToggles` row and renders Humans only + Include archived in `controls` (the tab bar). `ResourcesPanel` loses its type row's own state and takes the shared one. `FilterHint` and both call sites go.

`useActivityPanel` is shared with `/mini`, which stays out of scope: it takes an optional `filters: PageFilters` and falls back to its own `usePageFilters()` when the page passes none, so `MiniPage` keeps today's in-panel controls unchanged.

- [ ] **Step 6: Run the frontend tests**

Run: `cd ui && npx vitest run`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add ui/src
git commit -m "feat(ui): one Filters dropdown on the home page"
```

---

### Task 9: Worktree detail page

**Files:**
- Modify: `ui/src/pages/WorktreeDetailPage.tsx`, `ui/src/components/ResourceDetailPane.tsx`, `ui/src/components/search/SearchBar.tsx`
- Test: `ui/src/pages/WorktreeDetailPage.test.tsx`, `ui/src/components/ResourceDetailPane.test.tsx`

**Interfaces:**
- Consumes: everything from Tasks 4, 6, 7, 8.
- Produces: `SearchBar`'s `maxWidth?: number` prop (default 520).

- [ ] **Step 1: Write the failing tests** in `ui/src/pages/WorktreeDetailPage.test.tsx`:

```tsx
it("puts the search bar left of Unreads only and Filters, after Switch cmux", () => {})
it("omits Include archived from the dropdown", () => {})
it("shows no 'Filter ?' hint over the resource list", () => {})
it("sends the worktree's matching resource keys to the worktree timeline", () => {})
it("hides the event-category row while a resource is selected", () => {})
it("keeps the selected resource listed when a type filter would exclude it", () => {})
```

and in `ResourceDetailPane.test.tsx`: the pane renders no Unreads only / Humans only row.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd ui && npx vitest run src/pages/WorktreeDetailPage.test.tsx src/components/ResourceDetailPane.test.tsx`
Expected: FAIL

- [ ] **Step 3: Add `maxWidth` to `SearchBar`** (its root's `maxWidth: 520` becomes the prop) and move the detail page's search wrapper from `justifyContent: "flex-end"` to the left of the toolbar, directly after `cmuxButton`, with `maxWidth={320}`.

- [ ] **Step 4: Rewire `WorktreeDetailPage`** onto `usePageFilters()` (no `archived`), render `FiltersBar` after the search bar with `resourceSelected={Boolean(selected)}`, compute the key set from `resources.data`, pass it to `useWorktreeDetail`'s timeline, apply `matchesSubFilter` to `shownItems` alongside the existing type and unread rules, and drop `FilterHint`. Remove `ResourceDetailPane`'s `ActivityToggles` block.

- [ ] **Step 5: Run the frontend tests and the type check**

Run: `cd ui && npx vitest run && npx tsc --noEmit`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add ui/src
git commit -m "feat(ui): one Filters dropdown on the worktree page"
```

---

### Task 10: Documentation and the full suite

**Files:**
- Modify: `docs/web-ui-architecture.md`

- [ ] **Step 1: Document the change** in `docs/web-ui-architecture.md`: a "Filters" section covering the shared state, the per-value scope table, the `resources=` parameter and why the feed waits for the resource query; update the "Timeline" section's parameter list and any mention of the activity list's toggle row or the "Filter ?" hint.

- [ ] **Step 2: Run everything**

Run: `make test` and `go test -race -timeout 40m ./internal/webui/`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add docs/web-ui-architecture.md
git commit -m "docs: the Filters dropdown and the resources timeline filter"
```
