import { Group, Text } from "@mantine/core"
import type { ResourceDTO } from "../api/types"
import { byTypeOrder } from "../lib/resourceSummary"
import { shortResourceRef } from "../lib/resourceRef"
import { resourceBrandIcon } from "./ResourceTypeLine"
import { ResourceHoverCard } from "./tasks/LinkHoverCards"

/**
 * This icon's accessible name — the shortest thing that still identifies the
 * resource, since the preview behind it carries the detail. A Slack thread
 * has no short ref of its own, so its channel names it when known.
 */
function iconLabel(r: ResourceDTO): string {
  if (r.type === "slack" && r.channel_name) return `#${r.channel_name}`
  return shortResourceRef(r.type, r.id) || r.id
}

/**
 * A line standing in for resources the card does not list: how many, then
 * one brand icon PER RESOURCE — two Jira issues and two Slack threads are
 * four icons, not two — in the canonical type order.
 *
 * One icon per resource is the point: each is a hover target showing that
 * resource's own preview (the same `ResourceHoverCard` the task list's link
 * chips use), so running the mouse along the row reads out what the worktree
 * follows without opening it. A per-TYPE icon with a multiplier would have
 * no single resource to preview.
 *
 * `count` overrides the icons' own count, for a response that carries a
 * total but not the resources behind it: the count is still true, so the
 * line is still worth showing, with nothing to hover.
 */
export function CollapsedResourceRow({
  resources,
  count,
  noun,
  indent,
}: {
  resources: ResourceDTO[]
  /** Defaults to `resources.length`. */
  count?: number
  /** "focus" reads "+ 2 more focuses"; "related" reads "+ 2 related". */
  noun: "focus" | "related"
  /** Left padding, to line the row up with the resource lines above it. */
  indent?: number
}) {
  const n = count ?? resources.length
  if (n <= 0) return null
  const label = noun === "focus" ? (n === 1 ? "more focus" : "more focuses") : "related"
  return (
    <Group gap={6} wrap="wrap" align="center" pl={indent} data-collapsed-resource-row={noun}>
      <Text size="xs" c="dimmed">{`+ ${n} ${label}`}</Text>
      {byTypeOrder(resources).map((r) => (
        <ResourceHoverCard key={`${r.type}:${r.id}`} type={r.type} id={r.id}>
          {/* The hover target has to be one element that takes a ref, which
              the icons themselves don't all do. role=img + a name makes the
              row readable one icon at a time. */}
          <span role="img" aria-label={iconLabel(r)} style={{ display: "inline-flex" }}>
            {resourceBrandIcon(r.type)}
          </span>
        </ResourceHoverCard>
      ))}
    </Group>
  )
}
