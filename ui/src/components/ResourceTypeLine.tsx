import { Badge, Group, Loader, Text, Tooltip } from "@mantine/core"
import { IconDeviceLaptop, IconMessage, IconWorld } from "@tabler/icons-react"
import type { ResourceDTO } from "../api/types"
import { shortResourceRef } from "../lib/resourceRef"
import { LinkFavicon, ResourceStatusIcon } from "./ResourceStatusIcon"
import { SlackMark } from "./icons/SlackMark"
import { JiraMark } from "./icons/JiraMark"
import { GitHubMark } from "./icons/GitHubMark"
import { JiraPriorityIcon } from "./JiraPriorityIcon"
import { SearchHighlight } from "./search/SearchHighlight"

/**
 * Each resource type's name and badge colour. Its brand icon comes from
 * resourceBrandIcon below, which other places use on its own.
 */
const RESOURCE_TYPES: Record<string, { label: string; color: string }> = {
  pr: { label: "GitHub", color: "violet" },
  jira: { label: "Jira", color: "blue" },
  slack: { label: "Slack", color: "grape" },
  link: { label: "Link", color: "teal" },
}

/**
 * A resource type's brand icon.
 *
 * The icons are the same marks the activity feed's source toggles use, so a
 * type looks the same on a card as on the toggle that filters to it. A link
 * has no brand, so the globe stands in for one — and so does an unknown
 * type, which has no mark either.
 *
 * Exported for the places that show a type with no room for its badge: the
 * worktree card's collapsed rows, where a row of these stands in for a list
 * of resources.
 */
export function resourceBrandIcon(type: string, size = 14): React.ReactNode {
  switch (type) {
    case "pr":
      return <GitHubMark size={size} aria-hidden />
    case "jira":
      return <JiraMark size={size} aria-hidden />
    case "slack":
      return <SlackMark size={size} aria-hidden />
    default:
      return <IconWorld size={size} aria-hidden style={{ flexShrink: 0 }} />
  }
}

/**
 * Marks the PR whose branch this worktree has checked out. Teal, which no PR
 * status icon uses (those are green, violet, red and gray).
 */
export function CheckedOutMarker() {
  const label = "Checked out in this worktree"
  return (
    <Tooltip label={label}>
      <IconDeviceLaptop
        size={14}
        aria-label={label}
        role="img"
        style={{ color: "var(--mantine-color-teal-6)", flexShrink: 0 }}
      />
    </Tooltip>
  )
}

/**
 * Whether the poller has fetched anything about this resource yet. Until it
 * has, a PR or issue is just an id, and its card says so with a spinner.
 */
export function isEnriched(r: ResourceDTO): boolean {
  return Boolean(
    r.title || r.state || r.review_decision || r.ci_status || r.new_commits_since_review || r.author ||
    r.status || r.priority || r.issue_type || r.assignee || (r.labels && r.labels.length > 0) || r.updated_at
  )
}

/**
 * Whether this resource is still waiting on its first fetch. Slack threads
 * and links never are: a thread is usable from its id alone, and a link is
 * resolved once when added and never polled, so a spinner on it would never
 * stop.
 */
export function awaitsFetch(r: ResourceDTO): boolean {
  return r.type !== "slack" && r.type !== "link" && !isEnriched(r)
}

/**
 * This resource's own icon: its status (PR state, Jira issue type), a link's
 * favicon, or a spinner until it is fetched. A Slack thread gets a speech
 * bubble — its status icon is the Slack mark, which already leads the line —
 * the same glyph the activity feed uses for its replies. A link without a
 * favicon has none, as its fallback globe already leads the line.
 */
function resourceIcon(r: ResourceDTO, pending: boolean): React.ReactNode {
  if (r.type === "slack") {
    return (
      <IconMessage
        size={14}
        aria-label="slack thread"
        role="img"
        style={{ color: "var(--mantine-color-grape-6)", flexShrink: 0 }}
      />
    )
  }
  if (r.type === "link") return <LinkFavicon r={r} />
  if (pending) return <Loader size={12} color="dark.0" aria-label="loading" role="status" />
  return <ResourceStatusIcon r={r} />
}

/**
 * This resource's key: a PR number, an issue key (with its type, since Jira's
 * issue-type icons are small and not all obvious), a link's domain, a
 * thread's channel. Where the title can't identify a resource, this can.
 */
function resourceKey(r: ResourceDTO): string {
  switch (r.type) {
    case "pr":
      // "PR" restored to the number, which would otherwise be a bare "#1234".
      return `PR ${shortResourceRef("pr", r.id)}`
    case "jira":
      return r.issue_type ? `${r.issue_type} ${r.id}` : r.id
    case "slack":
      return r.channel_name ? `Thread in #${r.channel_name}` : "Thread"
    case "link":
      return shortResourceRef("link", r.id)
    default:
      return r.id
  }
}

/**
 * A resource's first line, everywhere one is listed: the type's brand icon
 * and badge, then this resource's own icon and key, then a Jira issue's
 * priority icon. The brand icon is decorative; the badge beside it names the
 * type.
 *
 * Shared by the worktree page's resource cards, the home page's worktree
 * cards and the activity feed's events so a resource is introduced the same
 * way on all of them.
 */
export function ResourceTypeLine({
  r,
  trailing,
  aside,
  pending = awaitsFetch(r),
}: {
  r: ResourceDTO
  /**
   * Whether to show the loading spinner in place of the status icon.
   * Defaults to awaitsFetch. The activity feed overrides it for a resource
   * it rebuilt from an event alone: that one is not tracked, so no fetch is
   * coming and a spinner would never stop.
   */
  pending?: boolean
  /** Flows inline right after the key, wrapping with it. */
  trailing?: React.ReactNode
  /**
   * Pinned to the line's right edge. It shares this row only, so on a narrow
   * card the line's own content wraps beside it while everything below the
   * line (title, badges) keeps the card's full width.
   */
  aside?: React.ReactNode
}) {
  const t = RESOURCE_TYPES[r.type]
  const line = (
    <Group gap={6} wrap="wrap" align="center" data-resource-type-line style={aside ? { flex: 1, minWidth: 0 } : undefined}>
      {resourceBrandIcon(r.type)}
      {/* The extra margin separates the TYPE (icon + badge) from what
          follows, which is about this resource in particular. */}
      <Badge size="xs" variant="light" color={t?.color} mr={6}>{t?.label ?? r.type}</Badge>
      {resourceIcon(r, pending)}
      <Text size="xs" c="dimmed"><SearchHighlight text={resourceKey(r)} /></Text>
      {r.type === "jira" && <JiraPriorityIcon r={r} />}
      {trailing}
    </Group>
  )
  if (!aside) return line
  return (
    // Centred, so the line's icons and text, the bells and the drag handle's
    // slot share one midline. (When a narrow card wraps the line, the aside
    // centres on the wrapped block.)
    <Group justify="space-between" wrap="nowrap" align="center" gap="xs">
      {line}
      <Group gap={6} wrap="nowrap" style={{ flex: "none" }}>{aside}</Group>
    </Group>
  )
}
