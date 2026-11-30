# Worktree card collapsed resources — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A home-page worktree card shows one focus resource in full and collapses the rest, and its related resources, into `+ N more focuses` / `+ N related` lines carrying one hoverable brand icon per resource.

**Architecture:** The server adds the related resources' DTOs (already built for the unread totals) to `worktreeSummary`. The client gains one shared `CollapsedResourceRow` that renders a count label plus one `ResourceHoverCard`-wrapped brand icon per resource; `WorktreeCard` renders `focus_resources[0]` plus two of those rows.

**Tech Stack:** Go (`internal/webui`), React + Mantine + TypeScript (`ui/`), vitest, Go testing.

**Spec:** `docs/superpowers/specs/2026-11-30-worktree-card-collapsed-resources-design.md`

## Global Constraints

- The card stays ONE link target: nothing inside it may be a nested link or stop propagation to open something else.
- Unread rendering keeps coming from the server aggregates (`has_unread`, `unread_count`), never from the listed resources.
- Type order everywhere is `pr`, `jira`, `slack`, then unknown types alphabetically (today's `TYPE_ORDER` in `ui/src/lib/resourceSummary.ts`).
- Line copy, exactly: `+ 1 more focus` / `+ 2 more focuses`, `+ 1 related` / `+ 2 related`.
- Brand icons come from `ResourceTypeLine`'s per-type table — no second table of type icons.

## Review Focus

- A worktree with exactly one focus resource and no related ones: no collapsed line at all, no stray `+ 0`. (Task 3)
- A response cached before `related_resources` existed: the related line still shows `related_count`, with no icons and no `undefined`. (Task 3)
- A resource of an unknown type in either row: it still gets an icon slot and a hover target rather than crashing the row. (Task 2)
- A focus resource matching the active search term while collapsed: `MatchWhy` still explains the match. (Task 3)
- A related resource no longer in `/api/all-resources` (unfollowed between requests): its hover preview says so instead of hanging. Covered by `ResourceDetails`' existing fallback; asserted in Task 2.

---

### Task 1: `related_resources` on the worktree summary

**Files:**
- Modify: `internal/webui/worktrees.go` (`worktreeSummary`, `WorktreeSummaries`)
- Modify: `docs/web-ui-architecture.md` (the `worktreeSummary` field list, ~line 317)
- Test: `internal/webui/worktrees_test.go`

**Interfaces:**
- Produces: `worktreeSummary.RelatedResources []resourceDTO` with JSON tag `related_resources`; always a non-nil slice; each element enriched exactly like a `FocusResources` element (`newResourceDTO` + `ix.fill`), in `resources.Load` order.

- [ ] **Step 1: Write the failing test**

Add `TestWorktreesEndpointRelatedResources` to `internal/webui/worktrees_test.go` (`t.Parallel()`, same shape as `TestWorktreesEndpointFocusResources`): register one worktree with a primary PR `o/r#1` and two related resources — a Jira issue `J-1` and a Slack thread `C1:1.1` — plus a second worktree with no resources. Upsert resource state for `J-1` (`{"summary":"Investigate flux","status":"In Progress"}`) so enrichment is observable. Assert on the unmarshalled `[]worktreeSummary`:

```go
if len(b1.RelatedResources) != 2 { t.Fatalf(...) }   // both related, no primaries
// ids present, order as loaded
// the Jira one is enriched (Status == "In Progress")
// FocusResources still holds exactly the PR
// PrimaryCount/RelatedCount/ResourceCount unchanged: 1, 2, 3
if !strings.Contains(string(body), `"related_resources":[]`) { t.Fatalf(...) }  // the empty worktree
if byBranch["b2"].RelatedResources == nil { t.Fatal(...) }
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd /Users/mturley/git/worktree && go test ./internal/webui/ -run TestWorktreesEndpointRelatedResources -v`
Expected: FAIL — `b1.RelatedResources` undefined (compile error).

- [ ] **Step 3: Add the field and fill it**

In `worktreeSummary`, after `FocusResources`, add `RelatedResources []resourceDTO` with tag `related_resources` and a comment saying why the DTOs travel (the card's collapsed row needs each related resource's identity for its hover preview; the counts cannot name one). In `WorktreeSummaries`, make the slice with `make([]resourceDTO, 0, len(rs))` beside `focus`, and in the `res.Related` branch append the DTO that is already built there for `filled` to it as well. Set it on the struct literal.

- [ ] **Step 4: Run it and watch it pass**

Run: `cd /Users/mturley/git/worktree && go test ./internal/webui/ -run 'TestWorktreesEndpoint' -v`
Expected: PASS (every `TestWorktreesEndpoint*`).

- [ ] **Step 5: Document the field**

In `docs/web-ui-architecture.md`'s `worktreeSummary` block add, under `focus_resources`:

```
related_resources []resourceDTO  // related resources, enriched; always [] never null
```

and a sentence after the `focus_resources` paragraph: the related ones travel too, with their identity, because the home-page card's collapsed `+ N related` row previews each one on hover; the counts (`related_count`, `related_by_type`) stay for callers that only ask "are there any?".

- [ ] **Step 6: Commit**

```bash
cd /Users/mturley/git/worktree
git add internal/webui/worktrees.go internal/webui/worktrees_test.go docs/web-ui-architecture.md
git commit --signoff -m "feat(webui): send a worktree's related resources, not just their counts"
```

---

### Task 2: `CollapsedResourceRow`

**Files:**
- Create: `ui/src/components/CollapsedResourceRow.tsx`
- Create: `ui/src/components/CollapsedResourceRow.test.tsx`
- Modify: `ui/src/components/ResourceTypeLine.tsx` (export the brand icon)
- Modify: `ui/src/lib/resourceSummary.ts` (type ordering helper; drop the dead summary functions)
- Delete: `ui/src/lib/resourceSummary.test.ts` tests of the deleted functions
- Modify: `ui/src/api/types.ts` (`related_resources` on `WorktreeSummary`)

**Interfaces:**
- Consumes: `worktreeSummary.related_resources` (Task 1).
- Produces:
  - `export function resourceBrandIcon(type: string, size?: number): React.ReactNode` in `ResourceTypeLine.tsx` — the per-type mark from the existing `RESOURCE_TYPES` table, the globe for `link`, and the globe for an unknown type too.
  - `export function byTypeOrder<T extends { type: string }>(rs: T[]): T[]` in `lib/resourceSummary.ts` — stable sort by `pr`, `jira`, `slack`, then unknown types alphabetically.
  - `export function CollapsedResourceRow({ resources, count, noun, indent }: { resources: ResourceDTO[]; count?: number; noun: "focus" | "related"; indent?: number })` in `CollapsedResourceRow.tsx` — renders nothing when `(count ?? resources.length) === 0`.
  - `related_resources?: ResourceDTO[]` on `WorktreeSummary` in `ui/src/api/types.ts`.

- [ ] **Step 1: Write the failing tests**

`ui/src/components/CollapsedResourceRow.test.tsx`, wrapped in `MantineProvider` + `QueryClientProvider` like `WorktreeCard.test.tsx`:

```tsx
it("labels the count and shows one icon per resource, in type order")
  // resources: [slack C1:1.1, jira J-1, jira J-2, slack C2:2.2]
  // getByText("+ 4 related"); four icons; their accessible names in order:
  // J-1, J-2, then the two threads
it("uses the singular for one")            // noun "focus" → "+ 1 more focus"
it("pluralises focus as focuses")          // two → "+ 2 more focuses"
it("renders nothing when there is nothing to collapse")   // [] → container empty
it("shows the count without icons when only a count is given")
  // resources: [], count: 2 → "+ 2 related", no icons
it("gives an unknown type an icon and a hover target")     // type "gitlab" still renders one
it("previews a resource on hover, as the task list does")
  // api.allResources mocked with the Jira issue; hover the icon;
  // await screen.findByText("Investigate flux")
it("previews an unfollowed resource as not followed")
  // api.allResources → []; hover; findByText(/no worktree follows it/)
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd /Users/mturley/git/worktree/ui && npx vitest run src/components/CollapsedResourceRow.test.tsx`
Expected: FAIL — cannot resolve `./CollapsedResourceRow`.

- [ ] **Step 3: Export the brand icon**

In `ResourceTypeLine.tsx` add `resourceBrandIcon(type, size = 14)` returning `RESOURCE_TYPES[type]?.icon` sized by `size`, falling back to the `link` entry's globe for an unknown type, and use it inside `ResourceTypeLine` so the table has one reader.

- [ ] **Step 4: Add the ordering helper**

In `ui/src/lib/resourceSummary.ts` keep `TYPE_ORDER`, add `byTypeOrder`, and delete `resourceSummary`, `relatedSummary`, `labelFor`, `TYPE_LABELS` and `orderedTypes` — `relatedSummary`'s caller goes away in Task 3 and the rest already have none. Drop their cases from `ui/src/lib/resourceSummary.test.ts` and test `byTypeOrder` instead (known types in order, unknown ones alphabetically last, stable within a type).

- [ ] **Step 5: Implement the row**

`CollapsedResourceRow.tsx`: a `Group` (gap 6, `wrap="wrap"`, `pl={indent}`) holding a `Text size="xs" c="dimmed"` with `+ ${count ?? resources.length} ${label}` — `label` is `more focus`/`more focuses` for `noun: "focus"` and `related` for `"related"` — followed by `byTypeOrder(resources)` mapped to `<ResourceHoverCard key type id>` (from `./tasks/LinkHoverCards`) wrapping a `<span role="img" aria-label={shortResourceRef(r.type, r.id) || r.id} style={{ display: "inline-flex" }}>{resourceBrandIcon(r.type)}</span>`. The span is the hover target because `HoverCard.Target` needs one element that takes a ref.

- [ ] **Step 6: Add the DTO field**

`ui/src/api/types.ts`: `related_resources?: ResourceDTO[]` on `WorktreeSummary`, with a one-line comment that an older cached response omits it (`related_count` then stands in).

- [ ] **Step 7: Run the tests and the type check**

Run: `cd /Users/mturley/git/worktree/ui && npx vitest run src/components/CollapsedResourceRow.test.tsx src/lib/resourceSummary.test.ts && npx tsc -b`
Expected: PASS, and no type errors.

- [ ] **Step 8: Commit**

```bash
cd /Users/mturley/git/worktree
git add ui/src/components/CollapsedResourceRow.tsx ui/src/components/CollapsedResourceRow.test.tsx ui/src/components/ResourceTypeLine.tsx ui/src/lib/resourceSummary.ts ui/src/lib/resourceSummary.test.ts ui/src/api/types.ts
git commit --signoff -m "feat(ui): a collapsed resource row of hoverable brand icons"
```

---

### Task 3: The card shows one focus resource

**Files:**
- Modify: `ui/src/components/WorktreeCard.tsx`
- Modify: `ui/src/components/WorktreeCard.test.tsx`
- Modify: `docs/web-ui-architecture.md` (the `WorktreeCard` bullet under "Responsive resource selection")

**Interfaces:**
- Consumes: `CollapsedResourceRow`, `related_resources` (Tasks 1 and 2).

- [ ] **Step 1: Write the failing tests**

In `WorktreeCard.test.tsx`, replace the `WorktreeCard related resources` describe block (its four cases assert the old per-type sentence) and add to it:

```tsx
it("shows only the first focus resource in full")
  // the two-resource `summary`: getByText("PR #1") and /Fix the widget/ present,
  // queryByText(/Investigate flux/) null, getByText("+ 1 more focus") present
it("collapses nothing with a single focus resource")
  // queryByText(/more focus/) null
it("shows both collapsed lines, focuses before related")
  // three focus + two related → "+ 2 more focuses" above "+ 2 related"
  // (compareDocumentPosition)
it("shows the related count without icons when the response predates related_resources")
  // related_count: 2, related_resources: undefined → "+ 2 related",
  // and no hover targets in that row
it("says nothing about related resources when there are none")
it("keeps the match explanation for a collapsed focus resource")
  // searched(["zucchini"], focus resources whose SECOND one matches)
  // → MatchWhy's text is rendered
it("is still a single link covering the whole card")   // already exists; must keep passing
```

Also update `shows the PR number and Jira key on each focus resource's first line` and `names each focus resource as plain content, never as its own link`: with the card collapsing, both become statements about the first resource only (keep the "never a link" half, drop the second resource's assertions).

- [ ] **Step 2: Run them and watch them fail**

Run: `cd /Users/mturley/git/worktree/ui && npx vitest run src/components/WorktreeCard.test.tsx`
Expected: FAIL — `+ 1 more focus` not found; the old related sentence still rendered.

- [ ] **Step 3: Collapse the card's resource list**

In `WorktreeCard.tsx`: drop the `relatedSummary` import and `related` local. Render `w.focus_resources[0]` alone in the existing `Stack gap="sm" mt="xs"`, then `<CollapsedResourceRow resources={w.focus_resources.slice(1)} noun="focus" indent={TYPE_LINE_INDENT} />` and `<CollapsedResourceRow resources={w.related_resources ?? []} count={w.related_resources?.length ?? w.related_count} noun="related" indent={TYPE_LINE_INDENT} />`. Keep the comment explaining why related resources are not listed in full, rewritten for the icon row. Narrow `suppressVia` to the FIRST focus resource (`w.focus_resources[0]`), with a comment: a collapsed resource shows no highlighted field, so its match still needs the `MatchWhy` line.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd /Users/mturley/git/worktree/ui && npx vitest run src/components/WorktreeCard.test.tsx && npx tsc -b`
Expected: PASS, no type errors.

- [ ] **Step 5: Document the card's new shape**

In `docs/web-ui-architecture.md`, the `WorktreeCard` bullet: it shows the FIRST focus resource in full and collapses the rest, plus the related ones, into `CollapsedResourceRow` lines — a count and one brand icon per resource, each previewing that resource on hover through the same `ResourceHoverCard` the task list uses. Fix the stale claim in the surrounding paragraph that a `FocusResourceLine` is a link to the resource (it has not been one since the card became a single target).

- [ ] **Step 6: Run the whole suite**

Run: `cd /Users/mturley/git/worktree/ui && npm test` and `cd /Users/mturley/git/worktree && go test ./internal/webui/ -timeout 40m`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
cd /Users/mturley/git/worktree
git add ui/src/components/WorktreeCard.tsx ui/src/components/WorktreeCard.test.tsx docs/web-ui-architecture.md
git commit --signoff -m "feat(ui): a worktree card shows one focus resource and collapses the rest"
```
