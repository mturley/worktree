# Filters dropdown — design

**Date:** 2026-12-18
**Status:** approved design, not yet planned

## Intent

The web UI's filters have grown up in three separate places that do not know
about each other:

- the **Activity list** owns the source toggles (GitHub / Jira / Slack /
  Tasks), the per-source event categories, and the Unreads only / Humans only
  / Include archived switches;
- the **Resources tab** owns its own type toggles (My Stuff / GitHub / Jira /
  Slack / Links) and the selected type's subfilters (PR state, CI failing,
  Jira status, Slack channel …);
- the **worktree list** and the **detail page's resource list** own nothing,
  and carry a "Filter ?" tooltip explaining that the controls over in the
  activity column narrow them too.

So the same three brand filters exist twice, in two unrelated states, and the
controls that narrow a list sit in a different column from the list. This
change gives every page **one Filters dropdown** beside the search bar, makes
the resource-type filter **one shared state** rendered in all three places,
and extends the resource subfilters so they narrow worktrees and activity as
well as resources.

### Why now

The filters are the main way to get from "everything I follow" to "the thing I
am looking at", and they are currently unfindable from the list they act on.
The hint tooltip is the admission of that.

## Goals

- One Filters dropdown per page, beside the search bar, on the home page and
  the worktree detail page.
- The GitHub / Jira / Slack filter is **one state**, rendered by one component
  in the activity list, the dropdown, and the Resources tab.
- The resource subfilters narrow **worktrees and activity** as well as
  resource lists.
- Unreads only moves out of the activity list to sit left of the dropdown, in
  both places.
- Humans only and Include archived move out of the activity list's body into
  its tab bar, as the Resources tab's sort controls already do.
- Every control in the dropdown is a second rendering of one state: toggling
  in either place toggles both.
- The dropdown's button summarises what is on, compactly.
- A Clear filters link sits right of the dropdown while filters are on.
- Works at 390px.

## Non-goals

- No change to what any individual filter means; only to where it lives and
  what it reaches.
- No new filters.
- No persistence: the filter state stays page state, as both halves are today.
  (Humans only keeps its existing per-browser persistence; Unreads only keeps
  its existing UI-wide store.)
- No change to the search bar's own behaviour, suggestions, or Esc chain,
  beyond its position and width on the detail page.
- The /mini page is out of scope: it keeps `useActivityPanel`'s own controls.

## Anti-goals

Things that would make this a failure even if it shipped:

- **Two sources of truth for any filter.** The point is one state; a "copy"
  that can drift is worse than the two states we have now, because it looks
  consistent.
- **A reachable combination that yields nothing by construction** — e.g.
  GitHub **and** Tasks, which no event can satisfy.
- **Client-side filtering of the paginated feed.** It would show 2 rows of a
  50-row page and bury the rest behind Load more. Every feed filter is
  server-side, and this change does not break that.
- **A filter you cannot find is replaced by a filter you cannot see is on.**
  The button's summary and the Clear filters link are load-bearing, not
  decoration.

## Constraints

- **The activity feed is paginated and filtered server-side.** Any filter that
  narrows the feed must narrow the SQL query.
- **The resource subfilter predicate lives in TypeScript**
  (`ui/src/lib/resourceListFilter.ts`, `matchesFilter`) over `AllResourceDTO`,
  which is client-side data the page already fetches.
- **Tasks are not resources.** `sourceFilter.ts` already special-cases the
  Tasks source so it narrows the feed and leaves resource lists whole; no
  resource has type `task`.
- **Link resources are never polled**, so they have no events: narrowing the
  feed by Links would empty it.
- The detail page has **no Include archived** (it is a home-page/global-feed
  setting) and no Resources *tab* — it has a resource list.
- SQLite via `modernc.org/sqlite` is built with
  `MAX_VARIABLE_NUMBER=32766`, so a long `IN (…)` is not a practical limit;
  Go's 1 MB request-header budget is the real ceiling and is far away.
- `internal/webui` tests must stay parallel-safe and use `testgit` fixtures
  (see `.claude/CLAUDE.md`).

## Approaches

The frontend work has only one sensible shape. The one real decision was how
the resource subfilters reach the server-side activity feed.

### 1. Client decides, server selects — **chosen**

The subfilter predicate stays exactly where it is, in TypeScript. Both pages
already hold the matching resource list as a cached query
(`useAllResources` on home, `useWorktreeDetail`'s resources on the detail
page), so the client computes which resources match and sends their keys to
the timeline endpoints as a new `resources=pr:123,jira:ABC-1` parameter. Go
gains one clause. The worktree cards reuse the same key set, which the home
page already has in `resourcesByPath`.

- **For:** one implementation of the predicate; small, mechanical Go change;
  the same parameter later makes any new subfilter (or My stuff) able to
  narrow the feed for free.
- **Against:** a long query string; and the feed cannot be right until the
  resource list has loaded, so with a subfilter on it must show its loading
  state until then rather than flash unfiltered events.

### 2. Server owns the filter

Teach the Go timeline queries the predicates themselves — PR state, CI status,
review decision, Jira status, Slack channel — against
`watcher_resource_state`.

- **For:** no query-size concern; the feed never waits on another query.
- **Against:** the predicate then exists twice, in TS for the lists and Go for
  the feed, and must be kept in step. That is the duplication this repo
  already regretted once with `inferResource`, and the subfilters are the part
  most likely to keep growing.

### 3. Lists only, leave the feed alone

Subfilters narrow resources and worktree cards; the feed ignores them.

- **For:** much the cheapest; the dropdown still consolidates everything.
- **Against:** drops the behaviour this change exists to add, and leaves the
  state where the cards say "3 worktrees" while the feed beside them shows
  events from PRs that are not among them.

**Decision: approach 1.**

## The design

### Shared filter state

One hook per page — working name `usePageFilters` — replaces
`useActivityFilter`'s `sources`/`categories` and `useResourcesView`'s
`filter.type`:

| Field | Meaning |
|---|---|
| `type: string \| null` | exactly one of `pr`, `jira`, `slack`, `task`, `mine`, `link`, or none |
| `resourceSub` | the selected type's resource subfilters (`prStates`, `prConditions`, `jiraStatuses`, `slackChannels`, `mine`) — today's `ResourceFilter` minus its `type` |
| `eventCats: string[]` | the selected type's activity event categories |
| `humansOnly` | unchanged `useHumansOnly` (per-browser store) |
| `archived` | unchanged `useHomeArchived`; home page only |

Setting `type` clears both `resourceSub` and `eventCats`, as both halves
already do today. `ResourceFilter.type` is removed; `useResourcesView` takes
the shared type and subfilters as arguments instead of owning them.

**The six type values are one single-select.** Picking one clears the others.
This is exactly what both places do today; it makes every reachable state
meaningful; and the one combination it forbids — GitHub *and* My stuff — is
already available through GitHub's own "My PRs" and Jira's "My issues"
subfilters.

### What each value reaches

The dropdown's section headings name the scope, and the scope is per value:

| Value | Worktree cards | Activity feed | Resource lists |
|---|---|---|---|
| `pr` / `jira` / `slack` | yes | yes | yes |
| `task` | no | yes | no (lists stay whole — today's behaviour) |
| `mine` / `link` | no | no (links have no events) | yes |

The resource subfilters follow their type: with `pr`/`jira`/`slack` selected
they narrow all three panes (this is the new behaviour); they do not exist for
the other three values.

**`mine` on the detail page.** `mine` is computed only in
`all_resources_api.go` (`isMine`, via `selfid`) and lives on
`AllResourceDTO`; `GET /api/worktree-resources` returns the plain
`ResourceDTO`, which carries every other subfilter field but not that one. The
dropdown is the same on both pages, so **`Mine` is added to
`WorktreeResources`' DTO** rather than My stuff and the "My PRs" / "My issues"
subfilters being quietly dropped on the detail page. That is this change's
only server work besides the `resources` parameter: one `selfid` lookup on
that endpoint, mirroring `isMine`, plus its Go tests and a `types.ts` field.

### Placement

**Home page header:** logo · search bar · **Unreads only** · **Filters ▾** ·
**Clear filters** `Esc` · HeaderActions.

**Detail page header:** the search bar moves from the right-hand end to the
left, directly after Switch cmux, and narrows (its own `maxWidth` drops from
520 to ~320 on this page); then Unreads only · Filters ▾ · Clear filters.

**At 390px (both pages):** the same controls with full labels, in one wrapping
row. With nothing on it fits one line; once filters are on, the Clear filters
link wraps to a line of its own. No control changes shape or loses its label
at narrow widths. (Considered and rejected: compressing Unreads only to a bare
dot toggle — it would be the one control nobody can identify — and giving the
filters a permanent second row, which costs sticky-header height on every
narrow page whether or not anything is filtered.)

### Dropdown contents

Three sections, each heading naming what it narrows:

1. **Worktrees, activity and resources**
   - row 1: the shared GitHub / Jira / Slack buttons
   - row 2: the selected type's **resource** subfilters, prefixed
     "GitHub PRs:" / "Jira issues:" / "Slack channels:"
2. **Activity**
   - row 1: Tasks
   - row 2: the selected type's **event categories**, prefixed
     "GitHub events:" / "Jira events:" / "Tasks:"
   - row 3: Humans only, Include archived (Include archived is omitted on the
     detail page)
3. **Resources**
   - My stuff, Links

**With a resource selected on the detail page, the event-category row is
hidden.** A selected resource's feed is fetched without an event-type filter,
so that row reaches nothing while the pane is open; the rest of the dropdown
stays, because it all still reaches something — Humans only narrows the
pane's feed, and the type buttons and resource subfilters narrow the resource
list behind it. This replaces today's behaviour, where selecting a resource
hid the source and event-type filters wholesale ("rather than left as dead
controls", `WorktreeDetailPage.tsx`); a header dropdown cannot hide, so only
the genuinely dead control does. Considered and rejected: leaving the row live
and useless, and passing the categories through to the pane's feed — the
categories belong to the selected *type*, which need not be the selected
resource's type.

The two subfilter rows get **distinct prefixes** ("GitHub PRs:" vs "GitHub
events:") because they sit nine lines apart, both belong to GitHub, and filter
different things — one narrows PRs by state, the other narrows the feed by
kind of event.

The panel's footer repeats **Clear filters** `Esc`, so filters can be cleared
without closing the panel.

**Clear filters turns Include archived off**, along with everything else in
the dropdown. It is in the dropdown and counted in the button's label, so
leaving it on would leave the button reading "+1" immediately after clearing —
which this design names as an anti-goal. The side effect is that clearing
drops the two archived queries' data; that is acceptable, and the alternative
is a filter the user cannot see is on. (Humans only is already cleared today,
so only Include archived changes here.)

### The button's label

Lead with the selected type's **icon**, then its first active subfilter by
name, then `+N` for everything else that is on:

| State | Label |
|---|---|
| nothing on | `⚙ Filters ▾` |
| GitHub | `⚙ ⬤ ▾` |
| GitHub + Open | `⚙ ⬤ Open ▾` |
| GitHub + Open + Merged | `⚙ ⬤ Open +1 ▾` |
| GitHub + Open + Comments + Humans only | `⚙ ⬤ Open +2 ▾` |
| Jira + In Progress | `⚙ ◆ In Progress ▾` |
| Tasks + Blockers | `⚙ ☑ Blockers ▾` |
| no type, Humans only | `⚙ Humans only ▾` |
| no type, Humans only + Archived | `⚙ Humans only +1 ▾` |
| no type, My stuff | `⚙ My stuff ▾` |

With no type picked, lead with the first active filter's own name. **Unreads
only never counts** toward the label or the `+N`: it lives outside the
dropdown. The button takes the active (blue) treatment while anything is on.
The label's width stays bounded whatever is on, which is what makes the
narrow-viewport row work.

### Shared components

- **`ResourceTypeFilter`** — the GitHub / Jira / Slack buttons, rendered in
  three places: the activity list, the dropdown, and the Resources tab. A prop
  suppresses the watcher freshness parenthetical ("(3m ago)") and the error
  mark, which show in the activity list only, as today. Tasks (activity) and
  My stuff / Links (resources) are rendered alongside it by each caller, from
  the same single-select state.
- **`FiltersMenu`** — the dropdown. Takes the shared state and a flag for
  whether Include archived applies.
- The existing `SeeEverythingLink` is the Clear filters link; its label
  already adapts ("Clear filters" when only filters are on, "See everything"
  when the search or Unreads only is too), and its `Esc` hint already follows
  each page's Esc chain through `NarrowingContext`.

### Removed

- **`FilterHint`** (the "Filter ?" tooltip) and both of its call sites, in the
  home page's worktree-list toolbar and the detail page's resource-list
  toolbar. The filters are no longer in another column, so there is nothing to
  explain.
- The activity list's `ActivityToggles` row: Unreads only goes to the header,
  Humans only and Include archived to the tab bar. (Whether the component
  itself survives for the tab-bar grouping is the builder's call.)
- **`ResourceDetailPane`'s own `ActivityToggles` row** — a second Unreads only
  + Humans only, for a selected resource's feed. They drive the same shared
  stores as the ones being relocated, so leaving them would put Unreads only
  both in the page header and inside the pane. Both go; the pane's feed keeps
  obeying them from the header and the dropdown.

### Server change

A new `resources` query parameter on `GET /api/timeline` and
`GET /api/worktree-timeline`: repeated and/or comma-separated `type:id` keys,
parsed like `resource_types` (malformed entries dropped, empty = no filter).
It becomes `TimelineQuery.ResourceKeys`, and adds one clause alongside the
existing resource-type clause, matching `er.resource_type` /
`er.resource_id`.

**The key set comes from a subfilter-only predicate.** `matchesFilter` folds
Unreads only in, and `useResourcesView` additionally applies the search's
`matchResource`; the feed's query already applies both `unread_only` and `q`
itself, server-side. Taking the keys from the rendered list would therefore
double-filter — and narrowing by whether a *resource* matches the query is not
the same as narrowing by whether an *event* does, so a PR whose title misses
the query but whose comment matches would vanish from the feed. So
`matchesFilter` is split: a type/subfilter-only half, which builds the key
set, and today's wrapper that adds Unreads only for the lists.

The client sends it only when a resource subfilter is actually narrowing —
that is, when `type` is `pr`/`jira`/`slack` and its subfilter group is
non-empty. Otherwise the parameter is absent and nothing changes. The keys are
sorted, so one selection in different click orders is one react-query cache
entry.

**Loading order.** With a subfilter on, the feed's result depends on the
resource query. Until that query has resolved the feed must show its loading
state rather than fetch unfiltered and then correct itself.

**Archived resources are in the key set.** `useAllResources` never returns
archived resources — they come from the separate, lazily-enabled
`useArchivedResources`. So on the home page the key set is computed from both,
and an archived resource that matches the subfilter stays in the feed. (Left
to `useAllResources` alone, Include archived plus any subfilter would silently
mean "archived off".) The loading rule above therefore covers that second
query too: turning Include archived on while a subfilter is on returns the
feed to its loading state until the archived resources arrive.

### Worktree cards

`filterWorktreeBySources` grows to take the matching resource key set as well
as the type, so a card keeps only resources that match both, and a card left
with none drops out — the same rule as today, with the subfilters added.

## What is left to the builder

- Naming: `usePageFilters`, `FiltersMenu`, `ResourceTypeFilter` are working
  names.
- The SQL form of the key clause (row values vs a concatenated `type:id`
  comparison) — whichever reads better next to the existing clauses.
- Whether `ActivityToggles` survives as the tab-bar grouping component or is
  replaced.
- Exact spacing, the dropdown's width, and which Mantine primitive carries the
  panel (`Popover` vs `Menu`).
- How the detail page's narrow toolbar row and the home header's wrapping row
  are expressed (both already wrap; this adds controls to them).
- Test placement, following the existing per-component test files.

## Implementation note

The work happens on a new git worktree, per the request.
