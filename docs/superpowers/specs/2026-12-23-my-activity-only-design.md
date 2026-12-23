# "My activity only" switch

## Intent

Let the user narrow an activity feed to what they did themselves, on its own
or combined with any other filter ("my Jira activity", "my comments on this
PR").

## Behavior

A switch labelled **My activity only**, directly after Humans only wherever
that appears:

- the home page's Activity tab bar
- the mini view's toggle row
- the Activity section of the Filters dropdown, on both pages

```
ACTIVITY
[Tasks]
( ) Human activity only  (•) My activity only  ( ) Include archived
```

It narrows the same feeds as Humans only: the home and mini feeds, a
worktree's unified feed, and a selected resource's feed. Worktree cards and
resource lists stay whole.

**What counts as mine**

| Event | Mine when |
|---|---|
| GitHub, Jira, Slack | `author_id` is the user's ID for that source in `self_identity` |
| Task | the actor is `user` (not `agent` or `system`) |

An agent posting with the user's own account counts, since it cannot be told
apart. An event with no recorded author never matches: CI, a PR closed
without merging, a push with mixed or unlinked commit authors, and some older
history. A source whose ID has not been resolved contributes nothing.

**With other filters**

- It is a filter like the rest: it counts in the Filters button's label and
  "+N", "See everything" clears it, and Mark all read is hidden while it is on.
- With Unreads only the feed is always empty, because the user's own events
  are never unread. The feed says "Your own activity is never unread." beside
  the zero count.
- With Humans only it changes nothing further.

**Not remembered.** Unlike Humans only, it is off after a reload or in a new
tab, but carries between pages within a tab. It is a way of looking back, not
a standing preference; left on, it would hide everyone else's new activity.

## Approaches

1. **A switch (chosen by Mike).** Combines with any source.
2. A pick-one button beside Tasks. Sits exactly where first asked for, but
   cannot combine with a source.
3. Filtering in the browser. No server change, but the feeds are paginated, so
   pages would come up short or empty while older matches exist.

## Implementation

**Server**

- `mine_only=true` on `/api/timeline` and `/api/worktree-timeline`;
  `TimelineQuery.MineOnly`.
- `selfid.MineSQL`, the positive of `NotMineSQL`, for the global timeline;
  `selfid.IsMine` for the worktree timeline's in-memory scan, applied before
  the row counts toward the limit.
- `tasks.FeedQuery` gains a user-actor-only condition, applied in SQL so pages
  stay full.

**UI**

- `useMineOnly`: an in-memory store shared by every feed in the tab.
- `mineOnly` / `setMineOnly` on `PageFilters`, included in `count`, `active`
  and `clear`, and in `filterSummary` after Humans only.
- `MineOnlyToggle`, and `mineOnly` through `useTimeline` and the API client,
  including the query key.

**Docs:** "Filters" and the timeline sections of `docs/web-ui-architecture.md`.

## Tests

- Go, both timelines: own, other people's, authorless and same-ID-other-source
  events; `user`/`agent`/`system` task events; combined with a source; a full
  page when matches are sparse.
- UI: the switch in each place, the request parameter and query key, the
  summary label, clearing, Mark all read hidden, and the Unreads only message.
- By eye: the home tab bar still fits with a third switch.

## Not included

A flag on `worktree search`, or the switch in the Pebble watch app.
