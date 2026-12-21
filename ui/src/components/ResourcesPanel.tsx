import { useMemo, type ReactNode } from "react"
import { ActionIcon, Alert, Button, Center, Group, Loader, NativeSelect, Stack, Text, Tooltip } from "@mantine/core"
import { IconSortAscending, IconSortDescending } from "@tabler/icons-react"
import type { ResourcesView } from "../hooks/useResourcesView"
import {
  EMPTY_FILTER, MINE_TYPE, hasResourceSortDirection, isResourceSortMode,
  type ResourceSortMode, type SortDir,
} from "../lib/resourceListFilter"
import { AllResourceRow } from "./AllResourceRow"
import { ResourceTypeFilter } from "./filters/ResourceTypeFilter"
import { SubFilters } from "./filters/SubFilters"

const SORT_LABELS: Record<ResourceSortMode, string> = {
  updated: "Last updated",
  created: "Created",
  status: "Status",
  unread: "Unread first",
  name: "Name",
}

const DIR_LABELS: Record<"updated" | "created" | "name", Record<SortDir, string>> = {
  updated: { asc: "Least recent first", desc: "Most recent first" },
  created: { asc: "Oldest first", desc: "Newest first" },
  name: { asc: "A → Z", desc: "Z → A" },
}

/** Each mode's natural first direction, used when switching to it. */
const DEFAULT_DIR: Record<ResourceSortMode, SortDir> = {
  updated: "desc", created: "desc", status: "asc", unread: "asc", name: "asc",
}

/**
 * The Resources tab's sort picker and count. Wide, the page puts it in the
 * right column's tab bar while this tab is active, as the worktree page does
 * with its tabs' controls; narrow, at the top of the panel.
 */
export function ResourcesTabControls({ view, unreadToggle }: {
  view: ResourcesView
  /**
   * The page's Unreads only switch: it narrows this list, and the Activity
   * tab's toggle row, where it otherwise lives, is out of sight here.
   */
  unreadToggle?: ReactNode
}) {
  const { mode, setMode, dir, setDir, query, all, shown, filtered } = view
  return (
    <Group gap="md" wrap="nowrap" align="center">
      {unreadToggle}
      <Group gap={6} wrap="nowrap" align="center">
        <NativeSelect
          size="xs"
          aria-label="Sort resources"
          value={mode}
          data={(Object.keys(SORT_LABELS) as ResourceSortMode[]).map((m) => ({ value: m, label: SORT_LABELS[m] }))}
          onChange={(e) => {
            const v = e.currentTarget.value
            if (!isResourceSortMode(v)) return
            setMode(v)
            setDir(DEFAULT_DIR[v])
          }}
        />
        {hasResourceSortDirection(mode) && (
          <Tooltip label={DIR_LABELS[mode as "updated" | "created" | "name"][dir]}>
            <ActionIcon variant="subtle" size="sm" aria-label="Toggle sort direction"
              onClick={() => setDir(dir === "asc" ? "desc" : "asc")}>
              {dir === "asc" ? <IconSortAscending size={16} /> : <IconSortDescending size={16} />}
            </ActionIcon>
          </Tooltip>
        )}
        {query.data && (
          <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
            {filtered ? `${shown.length} of ${all.length}` : `${all.length}`} {all.length === 1 ? "resource" : "resources"}
          </Text>
        )}
      </Group>
    </Group>
  )
}

/**
 * The home page's Resources tab: every resource any worktree follows, once
 * each, filterable. The type toggles are all-or-one like the Activity source
 * toggles; picking one opens that type's own filters, and switching type
 * clears them. The global unread-only toggle narrows it too. Sorting lives in
 * ResourcesTabControls; the state is the page's (useResourcesView).
 */
export function ResourcesPanel({ view, headerStyle, top, searchSummary }: {
  view: ResourcesView
  /** Rendered first inside the (pinned) header: the tab bar wide, the sort row narrow. */
  top?: React.ReactNode
  /** The "N resources match your search" line, directly above the results while searching. */
  searchSummary?: React.ReactNode
  /** Pins the controls at the top of a scrolling column; see pinnedStyle. */
  headerStyle?: React.CSSProperties
}) {
  const { query: q, all, shown, type, setType, filter, setFilter, unreadOnly, terms } = view
  const presentTypes = useMemo(() => new Set(all.map((r) => r.type)), [all])

  const controls = (
    <Stack
      gap="xs"
      style={headerStyle && { ...headerStyle, paddingBottom: "var(--mantine-spacing-xs)" }}
      data-tooltip-layer={headerStyle ? "pinned" : undefined}
      data-testid="resources-header"
    >
      {top}
      <ResourceTypeFilter
        value={type}
        // All-or-one; switching type drops the old type's subfilters.
        onChange={(t) => { setType(t); setFilter(EMPTY_FILTER) }}
        extra={[MINE_TYPE, "link"]}
        hideLink={!presentTypes.has("link")}
        wrap
      />
      <SubFilters all={all} type={type} filter={filter} onChange={setFilter} />
      {searchSummary}
    </Stack>
  )

  let body: React.ReactNode
  if (q.error && !q.data) {
    body = (
      <Alert color="red" variant="light" title="Couldn't load resources">
        <Group gap="sm">
          <Text size="sm">{q.error.message}</Text>
          <Button size="compact-sm" variant="light" onClick={() => void q.refetch()}>Retry</Button>
        </Group>
      </Alert>
    )
  } else if (!q.data) {
    body = <Center py="md"><Loader size="sm" /></Center>
  } else if (shown.length === 0 && all.length > 0 && (terms.length > 0 || unreadOnly || type !== null)) {
    // The "0 resources match your search/filters" or "with unread events"
    // line above says it.
    body = null
  } else if (shown.length === 0) {
    body = (
      <Text size="sm" c="dimmed" ta="center" py="md">
        {all.length === 0 ? "No worktree follows any resources yet." : "No resources match these filters."}
      </Text>
    )
  } else {
    body = (
      <Stack gap={2}>
        {shown.map((r) => <AllResourceRow key={`${r.type}:${r.id}`} r={r} />)}
      </Stack>
    )
  }

  return (
    <Stack gap={headerStyle ? 0 : "sm"}>
      {controls}
      {body}
    </Stack>
  )
}
