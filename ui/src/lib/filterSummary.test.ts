import { describe, expect, it } from "vitest"
import type { PageFilters } from "../hooks/usePageFilters"
import { filterSummary } from "./filterSummary"
import { EMPTY_FILTER, type ResourceFilter } from "./resourceListFilter"

interface State {
  type?: string | null
  sub?: Partial<ResourceFilter>
  cats?: string[]
  humansOnly?: boolean
  mineOnly?: boolean
  archived?: boolean
}

/** A PageFilters as the hook would build it, with its count derived the same way. */
function filters(s: State): PageFilters {
  const sub = { ...EMPTY_FILTER, ...s.sub }
  const type = s.type ?? null
  const cats = s.cats ?? []
  const subCount = sub.prStates.length + sub.prConditions.length + sub.jiraStatuses.length
    + sub.slackChannels.length + (sub.mine ? 1 : 0)
  const count = (type ? 1 : 0) + subCount + cats.length + (s.humansOnly ? 1 : 0) + (s.mineOnly ? 1 : 0) + (s.archived ? 1 : 0)
  return {
    type, sub, cats, humansOnly: !!s.humansOnly, mineOnly: !!s.mineOnly, archived: !!s.archived,
    subActive: subCount > 0, active: count > 0, count,
  } as PageFilters
}

const cases: [string, State, { type: string | null; lead: string | null; more: number }][] = [
  ["nothing on", {}, { type: null, lead: null, more: 0 }],
  ["GitHub", { type: "pr" }, { type: "pr", lead: null, more: 0 }],
  ["GitHub + Open", { type: "pr", sub: { prStates: ["OPEN"] } }, { type: "pr", lead: "Open", more: 0 }],
  ["GitHub + Open + My PRs", { type: "pr", sub: { prStates: ["OPEN"], mine: true } }, { type: "pr", lead: "Open", more: 1 }],
  ["GitHub + Open + Merged", { type: "pr", sub: { prStates: ["OPEN", "MERGED"] } }, { type: "pr", lead: "Open", more: 1 }],
  ["GitHub + Open + Comments + Humans only",
    { type: "pr", sub: { prStates: ["OPEN"] }, cats: ["comments"], humansOnly: true },
    { type: "pr", lead: "Open", more: 2 }],
  ["GitHub + CI failing", { type: "pr", sub: { prConditions: ["ci_failure"] } }, { type: "pr", lead: "CI failing", more: 0 }],
  ["GitHub + Comments", { type: "pr", cats: ["comments"] }, { type: "pr", lead: "Comments", more: 0 }],
  ["GitHub + My PRs", { type: "pr", sub: { mine: true } }, { type: "pr", lead: "My PRs", more: 0 }],
  ["Jira + My issues + In Progress", { type: "jira", sub: { mine: true, jiraStatuses: ["In Progress"] } }, { type: "jira", lead: "In Progress", more: 1 }],
  ["Jira + My issues", { type: "jira", sub: { mine: true } }, { type: "jira", lead: "My issues", more: 0 }],
  ["Jira + In Progress", { type: "jira", sub: { jiraStatuses: ["In Progress"] } }, { type: "jira", lead: "In Progress", more: 0 }],
  ["Slack + a channel", { type: "slack", sub: { slackChannels: ["#general"] } }, { type: "slack", lead: "#general", more: 0 }],
  ["Tasks + Blockers", { type: "task", cats: ["blockers"] }, { type: "task", lead: "Blockers", more: 0 }],
  ["GitHub + Humans only", { type: "pr", humansOnly: true }, { type: "pr", lead: "Humans only", more: 0 }],
  ["GitHub + Archived", { type: "pr", archived: true }, { type: "pr", lead: "Include archived", more: 0 }],
  ["no type, Humans only", { humansOnly: true }, { type: null, lead: "Humans only", more: 0 }],
  ["no type, Humans only + Archived", { humansOnly: true, archived: true }, { type: null, lead: "Humans only", more: 1 }],
  ["no type, My activity only", { mineOnly: true }, { type: null, lead: "My activity only", more: 0 }],
  ["Jira + My activity only", { type: "jira", mineOnly: true }, { type: "jira", lead: "My activity only", more: 0 }],
  ["Humans only + My activity only", { humansOnly: true, mineOnly: true }, { type: null, lead: "Humans only", more: 1 }],
  ["My activity only + Archived", { mineOnly: true, archived: true }, { type: null, lead: "My activity only", more: 1 }],
  ["no type, Archived", { archived: true }, { type: null, lead: "Include archived", more: 0 }],
  ["no type, My stuff", { type: "mine" }, { type: "mine", lead: "My stuff", more: 0 }],
  ["My stuff + Humans only", { type: "mine", humansOnly: true }, { type: "mine", lead: "My stuff", more: 1 }],
  ["Links", { type: "link" }, { type: "link", lead: "Links", more: 0 }],
]

describe("filterSummary", () => {
  it.each(cases)("%s", (_name, state, expected) => {
    expect(filterSummary(filters(state))).toEqual(expected)
  })

  it("never counts Unreads only", () => {
    // Unreads only lives outside the dropdown, so it is not a PageFilters field at all.
    expect(filterSummary(filters({}))).toEqual({ type: null, lead: null, more: 0 })
  })
})
