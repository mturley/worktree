import { describe, expect, it } from "vitest"
import type { AllResourceDTO } from "../api/types"
import { hasUnread } from "./unread"
import { EMPTY_FILTER, MINE_TYPE, distinctValues, matchesFilter, matchesSubFilter, sortResources, statusRank, timestampMs } from "./resourceListFilter"

const wt = [{ path: "/wt/a", repo: "r", branch: "a" }]
const res = (over: Partial<AllResourceDTO>): AllResourceDTO =>
  ({ type: "pr", id: "x", url: "u", primary: false, worktrees: wt, ...over })

const openPR = res({ id: "o/r#1", state: "OPEN", ci_status: "failure", mine: true, updated_at: "2026-01-03T00:00:00Z", created_at: "2025-12-01T00:00:00Z" })
const mergedPR = res({ id: "o/r#2", state: "MERGED", review_decision: "APPROVED", updated_at: "2026-01-01T00:00:00Z", created_at: "2025-12-05T00:00:00Z" })
const issue = res({ type: "jira", id: "J-1", status: "In Progress", mine: true, updated_at: "2026-01-02T00:00:00Z", unread_count: 2 })
const blocked = res({ type: "jira", id: "J-2", status: "Blocked" })
const thread = res({ type: "slack", id: "C1:1.0", channel_name: "eng", updated_ts: "1767400000.0001", has_unread: true })

describe("matchesFilter", () => {
  it("passes everything with no filter", () => {
    for (const r of [openPR, mergedPR, issue, thread]) expect(matchesFilter(r, null, EMPTY_FILTER, false)).toBe(true)
  })

  it("keeps only unread resources when unread-only is on", () => {
    expect([openPR, issue, thread].filter((r) => matchesFilter(r, null, EMPTY_FILTER, true))).toEqual([issue, thread])
  })

  it("narrows to a type", () => {
    expect([openPR, issue, thread].filter((r) => matchesFilter(r, "jira", EMPTY_FILTER, false))).toEqual([issue])
  })

  it("ORs values within a PR group and ANDs across groups", () => {
    const states = { ...EMPTY_FILTER, prStates: ["OPEN", "MERGED"] }
    expect([openPR, mergedPR].filter((r) => matchesFilter(r, "pr", states, false))).toEqual([openPR, mergedPR])
    const openFailing = { ...states, prStates: ["MERGED"], prConditions: ["ci_failure"] }
    expect([openPR, mergedPR].filter((r) => matchesFilter(r, "pr", openFailing, false))).toEqual([])
    const approvedOrFailing = { ...EMPTY_FILTER, prConditions: ["ci_failure", "approved"] }
    expect([openPR, mergedPR].filter((r) => matchesFilter(r, "pr", approvedOrFailing, false))).toEqual([openPR, mergedPR])
  })

  it("matches the conflicts condition on CONFLICTING only", () => {
    const f = { ...EMPTY_FILTER, prConditions: ["conflicts"] }
    expect(matchesFilter({ ...openPR, mergeable: "CONFLICTING" }, "pr", f, false)).toBe(true)
    expect(matchesFilter({ ...openPR, mergeable: "MERGEABLE" }, "pr", f, false)).toBe(false)
    expect(matchesFilter({ ...openPR, mergeable: undefined }, "pr", f, false)).toBe(false)
    expect(matchesFilter({ ...mergedPR, mergeable: "CONFLICTING" }, "pr", f, false)).toBe(false)
  })

  it("filters to my PRs and my issues", () => {
    expect([openPR, mergedPR].filter((r) => matchesFilter(r, "pr", { ...EMPTY_FILTER, mine: true }, false))).toEqual([openPR])
    expect([issue, blocked].filter((r) => matchesFilter(r, "jira", { ...EMPTY_FILTER, mine: true }, false))).toEqual([issue])
  })

  it("shows my PRs and issues together under My Stuff", () => {
    expect([openPR, mergedPR, issue, blocked, thread].filter((r) => matchesFilter(r, MINE_TYPE, EMPTY_FILTER, false))).toEqual([openPR, issue])
  })

  it("filters Jira by status and Slack by channel", () => {
    expect([issue, blocked].filter((r) => matchesFilter(r, "jira", { ...EMPTY_FILTER, jiraStatuses: ["Blocked"] }, false))).toEqual([blocked])
    expect(matchesFilter(thread, "slack", { ...EMPTY_FILTER, slackChannels: ["random"] }, false)).toBe(false)
  })
})

describe("matchesFilter with unread-only", () => {
  it("still excludes read resources when unreadOnly", () => {
    const f = { ...EMPTY_FILTER, prStates: ["OPEN"] }
    expect(matchesFilter(openPR, "pr", f, false)).toBe(true)
    expect(matchesFilter(openPR, "pr", f, true)).toBe(false)
    expect(matchesFilter(issue, "jira", EMPTY_FILTER, true)).toBe(true)
  })
})

describe("matchesSubFilter", () => {
  it("ignores unread state", () => {
    expect(hasUnread(openPR)).toBe(false)
    expect(matchesSubFilter(openPR, "pr", { ...EMPTY_FILTER, prStates: ["OPEN"] })).toBe(true)
  })

  it("with no type matches everything", () => {
    for (const r of [openPR, mergedPR, issue, blocked, thread]) expect(matchesSubFilter(r, null, EMPTY_FILTER)).toBe(true)
  })

  it("honours MINE_TYPE across pr and jira", () => {
    expect(matchesSubFilter(openPR, MINE_TYPE, EMPTY_FILTER)).toBe(true)
    expect(matchesSubFilter(issue, MINE_TYPE, EMPTY_FILTER)).toBe(true)
    expect(matchesSubFilter(mergedPR, MINE_TYPE, EMPTY_FILTER)).toBe(false)
    expect(matchesSubFilter({ ...thread, mine: true }, MINE_TYPE, EMPTY_FILTER)).toBe(false)
  })
})

describe("sortResources", () => {
  const all = [mergedPR, blocked, openPR, issue, thread]
  const ids = (rs: AllResourceDTO[]) => rs.map((r) => r.id)

  it("sorts by last updated, Slack threads by their ts, and undated last either way", () => {
    expect(ids(sortResources(all, "updated", "desc"))).toEqual(["C1:1.0", "o/r#1", "J-1", "o/r#2", "J-2"])
    expect(ids(sortResources(all, "updated", "asc"))).toEqual(["o/r#2", "J-1", "o/r#1", "C1:1.0", "J-2"])
  })

  it("sorts by created", () => {
    expect(ids(sortResources([openPR, mergedPR], "created", "desc"))).toEqual(["o/r#2", "o/r#1"])
  })

  it("sorts by status: blocked, in progress and open first, merged after", () => {
    expect(ids(sortResources(all, "status", "asc")).slice(0, 4)).toEqual(["J-2", "o/r#1", "J-1", "o/r#2"])
    expect(statusRank(thread)).toBeGreaterThan(statusRank(mergedPR))
  })

  it("puts unread first", () => {
    expect(ids(sortResources(all, "unread", "asc")).slice(0, 2)).toEqual(["C1:1.0", "J-1"])
  })
})

describe("helpers", () => {
  it("parses RFC3339 and Slack timestamps", () => {
    expect(timestampMs("1700000000.5")).toBe(1700000000500)
    expect(timestampMs("2026-01-01T00:00:00Z")).toBe(Date.UTC(2026, 0, 1))
    expect(timestampMs("garbage")).toBeNull()
    expect(timestampMs(undefined)).toBeNull()
  })

  it("lists the distinct values of one type", () => {
    expect(distinctValues([issue, blocked, issue, openPR], "jira", (r) => r.status)).toEqual(["Blocked", "In Progress"])
  })
})
