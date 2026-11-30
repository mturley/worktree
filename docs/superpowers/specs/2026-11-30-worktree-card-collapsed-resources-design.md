# Worktree card: collapsed focus resources with hoverable type icons

**Status:** approved 2026-11-30. Small change.

## Intent and why

A worktree card on the home page lists every focus resource in full
(`FocusResourceLine`: type line + title). A worktree that focuses several
resources therefore owns a tall card, and the home page scrolls for a list
whose job is to be scannable at a glance. The card should show one resource
in full and compress the rest.

At the same time the existing `+ 1 related Jira issue, 2 related Slack
threads` line spends a whole sentence on a breakdown that is really a shape:
how many, of what kind. A row of brand icons says the same thing in less
space, and — hovered — says far more than the sentence ever could, because
each icon can carry the resource's own preview. Mousing across the row
becomes the fast way to see what a worktree is following without opening it.

## Goals

- A card shows at most ONE focus resource in full.
- The remaining focus resources collapse to `+ N more focuses`, the related
  ones to `+ N related` — one line each, only when non-empty.
- Each of those lines carries one brand icon PER RESOURCE (2 Jira + 2 Slack
  → four icons), in the project's usual type order.
- Hovering an icon shows the SAME preview the task list's link chips show
  (`ResourceHoverCard`), so a mouse sweep along the row reads out the
  worktree's resources one by one.

## Non-goals

- No change to the worktree detail page, which has its own card
  (`WorktreeDetailCard`), or to the Resources tab.
- The icons are not individual links or selection affordances. The card
  stays one click target; clicking an icon navigates to the worktree, as
  clicking anywhere else on the card does.
- No new preview component. If the hover preview is wrong somewhere, it is
  wrong in the task list too, and that is a separate fix.

## Anti-goals

- A card that hides unread activity. The card's unread accent and badge
  already come from the server's worktree-wide aggregate, never from the
  listed resources, so collapsing lines must not change what is visible
  about unread.
- A search hit you cannot see. Search currently suppresses its "why" line
  when the matching focus resource is listed and highlighted on the card;
  with most of them collapsed, that suppression would hide the only
  explanation of the match.

## Constraints

- The card has every focus resource already (`focus_resources`), but the
  server sends related ones only as counts (`related_by_type`). The icons
  need identity, so the payload must carry the related resources.
- `ResourceHoverCard` needs only `(type, id)`: it looks the resource up in
  `/api/all-resources`, which contains every followed resource — related
  ones included. So no preview data has to travel on the summary.

## Approaches

1. **Send the related resources on the worktree summary** (chosen). The
   server already builds a full DTO for every related resource — it needs
   them for the unread totals (`filled` in `WorktreeSummaries`) — and
   throws them away. Adding `related_resources` costs no queries, only
   payload.
2. Derive them on the client from `/api/all-resources`, which lists each
   resource with the worktrees following it. Rejected: that DTO has no
   per-worktree `related` flag, so focus and related could not be told
   apart, and the home page would gain a dependency on a second request
   to render a card.
3. Keep the counts and give the icon row one icon per TYPE with a
   multiplier (`2× Jira`). Rejected: it defeats the point — a per-type
   icon has no single resource to preview, so hovering could not show a
   resource at all.

## The design

**Server** (`internal/webui/worktrees.go`): add
`RelatedResources []resourceDTO \`json:"related_resources"\`` to
`worktreeSummary`, built from the related DTOs already filled for the
unread totals, in the same order `resources.Load` returns them, and
initialized to an empty slice so it marshals as `[]`. Document it in
`docs/web-ui-architecture.md`'s `worktreeSummary` field list.

**Client:** one shared `CollapsedResourceRow` renders both lines: a count
label (`+ 2 more focuses` / `+ 2 related`, singular at 1) followed by one
`ResourceHoverCard`-wrapped brand icon per resource, resources sorted by
the project's existing type order (pr, jira, slack, then anything else
alphabetically) and otherwise left in server order. `ResourceTypeLine`
exports its brand icon per type so there is still one place that decides
what a type looks like. `WorktreeCard` renders `focus_resources[0]` as
today, then the two collapsed lines, indented like the resource lines;
`relatedSummary` and its now-dead neighbour in `lib/resourceSummary.ts`
go away, replaced by the type-ordering helper the row needs.

Search's `suppressVia` narrows to the ONE visible focus resource, so a
match on a collapsed resource keeps its `MatchWhy` line.

An older cached response has no `related_resources`: the line then shows
`related_count` with no icons rather than nothing, since the count is
still true.

## Left to the builder

Icon sizing and spacing to match the existing type line; the exact
accessible name on each icon; whether the row wraps or truncates on a
narrow card (wrapping is fine — the row is short).
