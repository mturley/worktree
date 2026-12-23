import type { PageFilters } from "../hooks/usePageFilters"
import { EVENT_CATEGORIES } from "./eventTypeFilter"
import { MINE_SUBFILTER_LABELS, PR_CONDITIONS, PR_STATES } from "./resourceListFilter"

export interface FilterSummary {
  /** The selected type, whose icon the button leads with. */
  type: string | null
  /** The first active filter, spelled out. */
  lead: string | null
  /** How many more are on besides the type and the lead. */
  more: number
}

/** `mine` and `link` are types with no subfilters, so their own label is the lead. */
const TYPE_LABELS: Record<string, string> = { mine: "My stuff", link: "Links" }

function labelOf(options: readonly { value: string; label: string }[], value: string): string {
  return options.find((o) => o.value === value)?.label ?? value
}

/**
 * What the Filters button says: the type's icon, its first active subfilter
 * spelled out, then `+more`. Subfilter values name themselves (a Jira status
 * or Slack channel is its own label), so only PR values and categories need a
 * lookup. Unreads only lives outside the dropdown and is never mentioned.
 */
export function filterSummary(f: PageFilters): FilterSummary {
  const { type, sub } = f
  const subLead = sub.prStates[0] !== undefined ? labelOf(PR_STATES, sub.prStates[0])
    : sub.prConditions[0] !== undefined ? labelOf(PR_CONDITIONS, sub.prConditions[0])
    : sub.jiraStatuses[0] ?? sub.slackChannels[0] ?? (sub.mine ? (type && MINE_SUBFILTER_LABELS[type]) || null : null)
  const catKey = f.cats[0]
  const catLead = catKey === undefined ? null
    : (type && EVENT_CATEGORIES[type]?.find((c) => c.key === catKey)?.label) ?? catKey

  const typeLead = type && TYPE_LABELS[type] ? TYPE_LABELS[type] : null
  const lead = typeLead ?? subLead ?? catLead ?? (f.humansOnly ? "Humans only" : f.mineOnly ? "My activity only" : f.archived ? "Include archived" : null)

  // The type is carried by the icon; when its own label is the lead, that is the same one.
  const spoken = (type ? 1 : 0) + (lead !== null && typeLead === null ? 1 : 0)
  return { type, lead, more: Math.max(0, f.count - spoken) }
}
