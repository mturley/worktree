import { Badge, Button, Divider, Group, Popover, Stack, Text } from "@mantine/core"
import { IconFilter } from "@tabler/icons-react"
import type { AllResourceDTO, ResourceDTO } from "../../api/types"
import type { PageFilters } from "../../hooks/usePageFilters"
import { filterSummary } from "../../lib/filterSummary"
import { EventTypeFilter } from "../EventTypeFilter"
import { HumansOnlyToggle } from "../HumansOnlyToggle"
import { ArchivedToggle } from "../ArchivedToggle"
import { SeeEverythingLink } from "../search/SeeEverythingLink"
import { ResourceTypeFilter, typeBrand } from "./ResourceTypeFilter"
import { SubFilters } from "./SubFilters"

/**
 * The two labels a type's subfilter rows carry: what its resource subfilters
 * narrow, then what its event categories narrow. They sit a few lines apart
 * and both belong to the same service, so each says what it filters. Empty
 * means the row has no label (Slack has one kind of event; Tasks have no
 * resource subfilters).
 */
const PREFIXES: Record<string, [string, string]> = {
  pr: ["GitHub PRs:", "GitHub events:"],
  jira: ["Jira issues:", "Jira events:"],
  slack: ["Slack channels:", ""],
  task: ["", "Tasks:"],
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <Text size="xs" fw={600} tt="uppercase" c="dimmed">{children}</Text>
  )
}

/** A row's prefix beside its controls; the controls bring their own wrapping. */
function Labelled({ prefix, children }: { prefix: string; children: React.ReactNode }) {
  return (
    <Group gap={6} align="flex-start" wrap="nowrap">
      {prefix && <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap", paddingTop: 2 }}>{prefix}</Text>}
      <div style={{ minWidth: 0 }}>{children}</div>
    </Group>
  )
}

/**
 * The Filters button and the panel it opens. The button says what is on, since
 * a filter the user cannot see is on is the failure this exists to avoid: with
 * nothing on it reads "Filters"; otherwise the type's icon, the lead filter
 * and a +N for the rest. Unreads only is not here (it sits beside the button)
 * and never counts.
 *
 * The section headings are the scope rule: the first narrows worktrees,
 * activity and resources, the second activity alone, the third resource lists
 * alone.
 */
export function FiltersMenu({ filters, all, canArchive, resourceSelected }: {
  filters: PageFilters
  /** For the data-derived subfilters (Jira statuses, Slack channels). */
  all: (AllResourceDTO | ResourceDTO)[]
  /** Include archived applies (home page only). */
  canArchive?: boolean
  /** A resource is selected, so the event-category row reaches nothing. */
  resourceSelected?: boolean
}) {
  const { type } = filters
  const summary = filterSummary(filters)
  const brand = summary.type ? typeBrand(summary.type) : undefined
  const [resourcePrefix, eventPrefix] = (type && PREFIXES[type]) || ["", ""]
  // A selected resource's feed is fetched without an event-type filter, so the
  // category row would reach nothing. Humans only and the subfilters still do.
  const showCats = type !== null && !resourceSelected

  return (
    <Popover position="bottom-start" shadow="md" width={460} trapFocus={false}>
      <Popover.Target>
        <Button
          size="compact-sm"
          variant={filters.active ? "light" : "default"}
          leftSection={brand && summary.lead === null
            ? <Group gap={4} wrap="nowrap"><IconFilter size={14} />{brand.icon}</Group>
            : brand ? brand.icon : <IconFilter size={14} />}
          aria-label={filters.active && summary.lead === null && brand ? `Filters: ${brand.label}` : undefined}
          rightSection={summary.more > 0 ? <Badge size="xs" circle={false} variant="filled">+{summary.more}</Badge> : undefined}
        >
          {filters.active ? summary.lead : "Filters"}
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm">
          <SectionHeading>Worktrees, activity and resources</SectionHeading>
          <ResourceTypeFilter value={type} onChange={filters.setType} values={["pr", "jira", "slack"]} wrap />
          {/* Only with a type selected: matchesSubFilter with no type matches everything. */}
          {type && (
            <Labelled prefix={resourcePrefix}>
              <SubFilters all={all} type={type} filter={filters.sub} onChange={filters.setSub} />
            </Labelled>
          )}
          <Divider />
          <SectionHeading>Activity</SectionHeading>
          <ResourceTypeFilter value={type} onChange={filters.setType} values={["task"]} wrap />
          {showCats && (
            <Labelled prefix={eventPrefix}>
              <EventTypeFilter sources={[type]} value={filters.cats} onChange={filters.setCats} />
            </Labelled>
          )}
          <HumansOnlyToggle value={filters.humansOnly} onChange={filters.setHumansOnly} />
          {canArchive && <ArchivedToggle value={filters.archived} onChange={filters.setArchived} />}
          <Divider />
          <SectionHeading>Resources</SectionHeading>
          <ResourceTypeFilter
            value={type}
            onChange={filters.setType}
            values={["mine", "link"]}
            hideLink={!all.some((r) => r.type === "link")}
            wrap
          />
          <Divider />
          <SeeEverythingLink />
        </Stack>
      </Popover.Dropdown>
    </Popover>
  )
}
