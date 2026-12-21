import { Divider, Group, Text } from "@mantine/core"
import type { AllResourceDTO, ResourceDTO } from "../../api/types"
import {
  MINE_SUBFILTER_LABELS, PR_CONDITIONS, PR_STATES, distinctValues, type ResourceFilter,
} from "../../lib/resourceListFilter"
import { Toggle } from "./Toggle"

function toggled(list: string[], v: string): string[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v]
}

/** The selected type's own filters, from its states and the data present. */
export function SubFilters({ all, type, filter, onChange, prefix }: {
  all: (AllResourceDTO | ResourceDTO)[]
  type: string | null
  filter: ResourceFilter
  onChange: (f: ResourceFilter) => void
  /** A label before the toggles, naming what they narrow where two rows sit together. */
  prefix?: string
}) {
  const lead = prefix ? <Text size="xs" c="dimmed">{prefix}</Text> : null
  const sep = <Divider orientation="vertical" />
  if (type === "pr") {
    return (
      <Group gap={4} wrap="wrap" data-testid="resource-subfilters">
        {lead}
        {PR_STATES.map((s) => (
          <Toggle key={s.value} active={filter.prStates.includes(s.value)}
            onClick={() => onChange({ ...filter, prStates: toggled(filter.prStates, s.value) })}>{s.label}</Toggle>
        ))}
        {sep}
        {PR_CONDITIONS.map((c) => (
          <Toggle key={c.value} active={filter.prConditions.includes(c.value)}
            onClick={() => onChange({ ...filter, prConditions: toggled(filter.prConditions, c.value) })}>{c.label}</Toggle>
        ))}
        {sep}
        <Toggle active={filter.mine} onClick={() => onChange({ ...filter, mine: !filter.mine })}>{MINE_SUBFILTER_LABELS.pr}</Toggle>
      </Group>
    )
  }
  if (type === "jira") {
    const statuses = distinctValues(all, "jira", (r) => r.status)
    return (
      <Group gap={4} wrap="wrap" data-testid="resource-subfilters">
        {lead}
        {statuses.map((s) => (
          <Toggle key={s} active={filter.jiraStatuses.includes(s)}
            onClick={() => onChange({ ...filter, jiraStatuses: toggled(filter.jiraStatuses, s) })}>{s}</Toggle>
        ))}
        {statuses.length > 0 && sep}
        {/* Assigned to or reported by the user. */}
        <Toggle active={filter.mine} onClick={() => onChange({ ...filter, mine: !filter.mine })}>{MINE_SUBFILTER_LABELS.jira}</Toggle>
      </Group>
    )
  }
  if (type === "slack") {
    const channels = distinctValues(all, "slack", (r) => r.channel_name)
    if (channels.length === 0) return null
    return (
      <Group gap={4} wrap="wrap" data-testid="resource-subfilters">
        {lead}
        {channels.map((c) => (
          <Toggle key={c} active={filter.slackChannels.includes(c)}
            onClick={() => onChange({ ...filter, slackChannels: toggled(filter.slackChannels, c) })}>#{c}</Toggle>
        ))}
      </Group>
    )
  }
  return null
}
