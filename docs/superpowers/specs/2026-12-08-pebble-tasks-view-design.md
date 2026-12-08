# Pebble watch app: task view options, subtasks, task activity, menu glyphs

A round of changes to the watch app (`pebble/`, 1.2.0 → 1.3.0) and its
server API (`/api/smartwatch/*`). Builds on
`2026-12-01-pebble-watch-app-design.md` and
`2026-12-04-pebble-watch-tweaks-design.md`.

## Why

The user uses the Tasks tab daily and wants it to read like the web UI's task
list: in-progress and starred tasks pinned on top under headings, the same
view options. They want to see a task's subtasks and get from a task to its
activity the way a resource leads to its activity. And the menu's ✓ and ▸
glyphs show as rectangles: the watch's menu font lacks them.

## Goals

1. **View options on Tasks**, from the hold-Select menu, remembered on the
   watch: Pin in progress (default on), Pin starred (default on), Show
   completed (off), Include archived (off; offered only while Show completed
   is on), Sort (Priority default, State, Due date, Updated, Custom).
2. **Grouping as the web UI does it** (`ui/src/lib/taskSections.ts`,
   `buildSections`): with Pin in progress, in-progress open tasks first and
   only there; with Pin starred, the remaining starred open tasks next and
   only there; then the rest; then Completed (newest completed first) when
   shown. Each non-empty group has a heading: "In progress", "Starred",
   "Other tasks", "Completed". Within a group, tasks follow the sort
   (Priority sort orders by priority high → none, then master order; State:
   in progress before not started, then master; Due: dated first by date,
   then master; Updated: newest first; Custom: master order). The Priority
   and State sorts' sub-sections inside a group are not headed (the web UI
   heads only groups). Headings show only when a pinned group (In progress
   or Starred) is shown with tasks, as the web UI's `groupHeaders`: otherwise
   (pins off, or no pinned tasks, even with completed shown) the list is one
   unheaded run.
3. **Subtasks in a task's detail**, read-only, after the description: one
   line each, `[x] text` or `[ ] text`, in their stored order.
4. **A task's activity list**: Select on a task's detail opens it, and it
   replaces the detail (Back returns to the Tasks list, not to the detail);
   the detail's strip shows the open icon for Select; the menu stays on hold.
   It lists what the web UI's task Activity tab shows under "Everything": the
   task's own events merged with its linked resources' events, newest first.
   It behaves like a resource's activity list: rows open event details,
   the activity filters (Unread only, Humans only, Type) apply, and mark all
   read marks what the list shows under those filters.
5. **Menu glyphs**: no ✓ or ▸ anywhere in menu labels. A toggle reads
   "Unread only: On" / "Unread only: Off"; a submenu label ends in an
   ellipsis, "Type…", "Sort…", "View…" (the ellipsis already renders in
   "Mark all read…"). A sort choice reads "Priority: On" for the current
   one, plain for the others.

6. **A small settings bar at the bottom of every filtered or sorted list**
   (added by the user during design): one line, small font, summarising
   what shapes the list. Activity, a resource's activity and a task's
   activity show their filters ("Unread · Humans · CI", "All activity" when
   none); Tasks shows its sort and view ("Priority · Pinned: in progress,
   starred · +completed"). The Resources list (no filters, fixed sort) has
   no bar. The list's header then names only the list (or the resource or
   task), no longer the filters. The toast, when up, covers the bar.

## Non-goals

- Checking off subtasks, starring, changing state or priority from the watch.
- The web UI's search, the custom-order drag, per-resource pills in the
  task activity (only "Everything").
- Filters on the Tasks list itself (the activity filters stay activity-only).

## Anti-goals

- Group headings that can be selected, or that break the row index the
  phone uses to resolve a selected task (the index → row map).
- A view or sort that differs from the web UI's for the same options.

## Approaches considered

**Where grouping happens.**
- *Server builds the groups (chosen).* `GET /api/smartwatch/tasks` takes the
  view options and answers rows already grouped and ordered, with heading
  rows. One Go port of `buildSections`' grouping and sorts, tested against
  the same cases as the TS; PKJS and the watch stay dumb.
- *PKJS groups.* Needs every task field on the phone and a third copy of the
  logic in JS, tested apart from the web UI's.

**How headings reach the watch.**
- *Heading rows in the list (chosen).* A row of kind `H` with the heading as
  its title, drawn like a MenuLayer section header and skipped by Up/Down
  and by Select. The rowstore, paging and the phone's index map are
  unchanged: a heading is just a row.
- *MenuLayer sections.* Real headers, but every index in the app would
  become (section, row), and the phone's index map with it.

## Design

### Server

- `GET /api/smartwatch/tasks` takes `pin_in_progress`, `pin_starred`,
  `show_completed`, `include_archived` (`1`/`0`) and `sort`
  (`priority|state|due|updated|custom`). Absent parameters take the web UI's
  defaults (pins on, completed and archived off, Priority). No compatibility
  with 1.2.0 watches is needed (the user is the only user and installs both
  together).
- Heading rows: `{"kind": "H", "title": "In progress"}`, no id; placed before
  each non-empty group, only when a pinned group (In progress or Starred) is
  shown with tasks (as the web UI's `groupHeaders`); otherwise no headings.
- Mark all read on the Tasks list (scope `tasks`) covers the tasks the list
  shows under the same view options (the scope carries them), as it covers
  "the listed tasks" today.
- Task detail gains `subtasks: [{text, checked}]` (all of them, each text cut
  to the row title cap; total body still within the detail's byte cap — cut
  the list with "… and N more" when it would overflow).
- `GET /api/smartwatch/activity` takes `task_id=<id>` (exclusive with
  `resource_type`/`resource_id`): the task's "Everything" feed, the same
  merge `handleTaskActivity` does with `filter=all` (moved into a method
  both call, per the project's "read logic in one method" rule), paged by
  `before`, with the activity filters applied to each page (a page may come
  back shorter than the limit; `next` still continues it).
- Mark all read scope `task_activity` (`task_id`, filters): what that list
  shows, filtered. The existing `task` scope (the task's own events, used by
  the task detail's "Mark its activity read…") stays.

### PKJS

- Sends the view options with every Tasks list request (a new `TASK_VIEW`
  message key: bits 0 pin in progress, 1 pin starred, 2 show completed,
  3 include archived; bits 8-10 sort index in the order priority, state,
  due, updated, custom).
- A new list kind `LIST_TASK_ACTIVITY` (6) for a task's activity, keyed by
  the task row's index like `LIST_RESOURCE_ACTIVITY`; mark all read scope
  from it is `task_activity`.
- Heading rows pass through as rows (kind `H`).
- Subtasks are appended to the detail body text as lines.

### Watch

- View options persisted (new persist key), sent as `TASK_VIEW`.
- Tasks list hold-Select menu: "View…" level (the four toggles, Include
  archived only while Show completed is on), "Sort…" level (five choices).
  A change reloads the list from the top.
- Heading rows: drawn like `menu_cell_basic_header_draw`, shorter than a
  task row; Up/Down skip them (a list that starts with a heading selects the
  first task); Select on one does nothing; mark-all/open actions never
  target one.
- Task detail: Select opens the task's activity list in place of the detail
  (Back returns to Tasks); strip Select icon
  `STRIP_OPEN`. Subtasks show in the body as sent.
- Task activity list: header is the task's ref and title (like a resource
  activity list's resource), the activity filters apply, mark all read
  marks it.
- Labels: CHECK/MORE glyphs replaced as in goal 5.
- Settings bar (goal 6): a layer under the list, inside the content width
  (left of the strip), ~18 px, `FONT_KEY_GOTHIC_14`, its text built by pure
  functions (`filters_summary`, `task_view_summary`, host-tested; the
  `filters_header` is replaced by `filters_summary`; headers are the list
  name, or the resource's or task's title).
  The list's MenuLayer shrinks by the bar's height on lists that have one.
- Version 1.3.0.

## Constraints

- No backward compatibility with older watch apps is required.
- Read logic in methods both the handler and any CLI use (CLAUDE.md).
- Go tests for the grouping (one test per sort × pins case the TS tests
  cover, ported), the params, headings, subtasks, the task activity query,
  the `task_activity` scope; Node tests for `TASK_VIEW`, the new list kind
  and scope; host C tests for any pure unit (view bits, heading skip
  logic).
- Platform findings to `docs/reverse-engineering/pebble-platform.md`
  (the ✓/▸ glyphs render as rectangles in ActionMenu labels; … renders).

## Left to the builder

Heading row height and look; exact cut of long subtask lists; whether the
heading-skip logic is a pure unit (preferred, host-tested).
