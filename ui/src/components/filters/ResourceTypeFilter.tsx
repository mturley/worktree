import { Group, Text } from "@mantine/core"
import { IconChecklist, IconUser, IconWorld } from "@tabler/icons-react"
import { WatcherErrorMark } from "../WatcherErrorMark"
import { useWatchers } from "../../hooks/useWatchers"
import { useNow } from "../../hooks/useNow"
import { relativeTime } from "../../lib/relativeTime"
import type { WatcherStatus } from "../../api/types"
import { SlackMark } from "../icons/SlackMark"
import { JiraMark } from "../icons/JiraMark"
import { GitHubMark } from "../icons/GitHubMark"
import { TASK_SOURCE } from "../../lib/sourceFilter"
import { MINE_TYPE } from "../../lib/resourceListFilter"
import { Toggle } from "./Toggle"
import type { FILTER_TYPES } from "../../lib/pageFilters"

type FilterValue = (typeof FILTER_TYPES)[number]

/**
 * Every value this filter can hold. The first three are the watched services;
 * the rest are offered only where the caller lists them in `extra`.
 *
 * The brand marks are the official artwork, inlined from their own files and
 * never tinted. GitHub's Invertocat is monochrome by design; the white variant
 * is the one GitHub ships for dark backgrounds, so it is the artwork rather
 * than a tint. Tasks and Links have no brand: the checklist in the task accent
 * matches the task dots.
 */
const BRANDS: FilterValue[] = ["pr", "jira", "slack"]
const TYPES: Record<FilterValue, { label: string; icon: React.ReactNode }> = {
  pr: { label: "GitHub", icon: <GitHubMark size={14} /> },
  jira: { label: "Jira", icon: <JiraMark size={14} /> },
  slack: { label: "Slack", icon: <SlackMark size={14} /> },
  [TASK_SOURCE]: { label: "Tasks", icon: <IconChecklist size={14} color="var(--task-accent)" aria-hidden /> },
  // Not a type: PRs and Jira issues that are the user's own, together.
  [MINE_TYPE]: { label: "My Stuff", icon: <IconUser size={14} /> },
  link: { label: "Links", icon: <IconWorld size={14} /> },
}

/**
 * A source's freshness, shown inside its button.
 *
 * The time is the last SUCCESSFUL run, never the last attempt: a fresh
 * timestamp beside a failure icon would read as "just worked", which is the
 * opposite of the truth. A source that has never succeeded shows nothing at
 * all rather than "never" — on a fresh install nothing is wrong yet.
 */
function WatcherStatusLabel({ status, now }: { status?: WatcherStatus; now: Date }) {
  if (!status) return null
  // `now` is unused in the arithmetic — relativeTime reads the clock itself —
  // but taking it as a prop is what re-renders this every tick, so "3m ago"
  // does not sit frozen at whatever it said when the page loaded.
  void now
  const ago = status.last_success ? relativeTime(status.last_success) : null
  if (!ago && !status.has_error) return null

  return (
    <>
      {ago && (
        // A margin, not a leading space in the string: this sits in the
        // Button's flex label, and whitespace at the start of a flex item is
        // collapsed away, so the space silently never rendered.
        <Text span size="xs" c="dimmed" style={{ whiteSpace: "nowrap", marginLeft: 4 }}>
          {`(${ago})`}
        </Text>
      )}
      <WatcherErrorMark status={status} />
    </>
  )
}

/**
 * Buttons that narrow a list to one resource type.
 *
 * Single-select: picking Jira drops GitHub, and clicking the active one clears
 * back to no type, so the states are "all" or "exactly one", never a subset.
 * This one component is rendered by the activity list, the Filters dropdown
 * and the Resources tab, over the same value.
 */
export function ResourceTypeFilter({ value, onChange, showStatus, extra = [], values, hideLink, wrap = false }: {
  value: string | null
  onChange: (t: string | null) => void
  /** Show each source's "(3m ago)" and its error mark. Activity list only. */
  showStatus?: boolean
  /** Extra single-select values rendered after the three: "task", or "mine" and "link". */
  extra?: FilterValue[]
  /**
   * Exactly these values, in this order, instead of the three plus `extra`. The
   * Filters dropdown renders the one single-select in three sections, each over
   * its own subset, all writing the same value.
   */
  values?: FilterValue[]
  /** Hide "link" unless some resource has that type (the Resources tab's rule). */
  hideLink?: boolean
  /** Let the buttons wrap onto further lines. Off by default: the activity list keeps one row. */
  wrap?: boolean
}) {
  const { data } = useWatchers()
  // A minute is enough for "Nm ago"; a per-second tick would re-render the
  // buttons every second to change nothing.
  const now = useNow(60_000)
  const statusFor = (type: string) => data?.watchers.find((w) => w.type === type)
  const types = (values ?? [...BRANDS, ...extra]).filter((t) => !(hideLink && t === "link"))

  return (
    <Group gap={4} wrap={wrap ? "wrap" : "nowrap"}>
      {types.map((type) => (
        <Toggle
          key={type}
          icon={TYPES[type].icon}
          active={value === type}
          onClick={() => onChange(value === type ? null : type)}
        >
          {TYPES[type].label}
          {showStatus && <WatcherStatusLabel status={statusFor(type)} now={now} />}
        </Toggle>
      ))}
    </Group>
  )
}

/** A type's icon and label, for the Filters button, which leads with the selected type. */
export function typeBrand(type: string): { label: string; icon: React.ReactNode } | undefined {
  return (TYPES as Partial<Record<string, { label: string; icon: React.ReactNode }>>)[type]
}
