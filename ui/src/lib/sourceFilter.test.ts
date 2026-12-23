import { describe, expect, it } from "vitest"
import type { ResourceDTO, WorktreeSummary } from "../api/types"
import { serializeResourceKey } from "./resourceKey"
import { filterWorktreeBySources, matchesSources } from "./sourceFilter"

const res = (type: string, id: string) => ({ type, id, primary: true }) as ResourceDTO

const wt = (over: Partial<WorktreeSummary> = {}): WorktreeSummary => ({
  path: "/w", repo: "r", branch: "b", on_disk: true, resource_count: 0, primary_count: 0,
  latest_event_ts: "", primary_by_type: {}, related_count: 0, focus_resources: [],
  ...over,
})

describe("matchesSources", () => {
  it("treats no selection as every source", () => {
    expect(matchesSources("jira", null)).toBe(true)
  })
  it("matches only the selected sources", () => {
    expect(matchesSources("jira", "jira")).toBe(true)
    expect(matchesSources("pr", "jira")).toBe(false)
  })
})

describe("the Tasks type", () => {
  // Tasks are not resources: picking Tasks narrows the FEED to task events,
  // and leaves the resource lists and worktree cards whole rather than
  // emptying them (no resource has type "task").
  it("does not narrow resources", () => {
    expect(matchesSources("pr", "task")).toBe(true)
    const w = wt({ focus_resources: [res("pr", "1")] })
    expect(filterWorktreeBySources(w, "task", null)).toBe(w)
  })
})

describe("filterWorktreeBySources", () => {
  it("returns the worktree untouched with no selection", () => {
    const w = wt({ focus_resources: [res("pr", "1")] })
    expect(filterWorktreeBySources(w, null, null)).toBe(w)
  })

  it("keeps only focus resources and related counts of the selected type", () => {
    const w = wt({
      focus_resources: [res("pr", "1"), res("jira", "J-1")],
      related_by_type: { slack: 2, jira: 1 },
    })
    const out = filterWorktreeBySources(w, "jira", null)
    expect(out?.focus_resources.map((r) => r.id)).toEqual(["J-1"])
    expect(out?.related_by_type).toEqual({ jira: 1 })
  })

  it("keeps only related resources of the selected type", () => {
    // The card shows one icon per related RESOURCE, so filtering the counts
    // alone would leave a filtered-out type's icon on the row.
    const w = wt({
      related_count: 3,
      related_by_type: { slack: 2, jira: 1 },
      related_resources: [res("slack", "s1"), res("slack", "s2"), res("jira", "J-9")],
    })
    const out = filterWorktreeBySources(w, "jira", null)
    expect(out?.related_resources?.map((r) => r.id)).toEqual(["J-9"])
  })

  it("drops a worktree whose related resources are all of other types", () => {
    const w = wt({ related_count: 1, related_by_type: { slack: 1 }, related_resources: [res("slack", "s1")] })
    expect(filterWorktreeBySources(w, "jira", null)).toBeNull()
  })

  it("keeps a worktree whose only match is a related resource", () => {
    const w = wt({ focus_resources: [res("pr", "1")], related_by_type: { slack: 1 } })
    const out = filterWorktreeBySources(w, "slack", null)
    expect(out?.focus_resources).toEqual([])
    expect(out?.related_by_type).toEqual({ slack: 1 })
  })

  it("drops a worktree with nothing of the selected type", () => {
    const w = wt({ focus_resources: [res("pr", "1")], related_by_type: { jira: 0 } })
    expect(filterWorktreeBySources(w, "jira", null)).toBeNull()
  })

  it("tolerates a missing related_by_type", () => {
    expect(filterWorktreeBySources(wt({ focus_resources: [res("pr", "1")] }), "pr", null)).not.toBeNull()
    expect(filterWorktreeBySources(wt(), "pr", null)).toBeNull()
  })
})

describe("filterWorktreeBySources with a key set", () => {
  const w = wt({
    focus_resources: [res("pr", "o/r#1"), res("pr", "o/r#2")],
    related_count: 1,
    related_by_type: { pr: 1 },
    related_resources: [res("pr", "o/r#3")],
  })

  it("keeps only resources whose key is in the set", () => {
    const out = filterWorktreeBySources(w, "pr", [serializeResourceKey({ type: "pr", id: "o/r#2" })])
    expect(out?.focus_resources.map((r) => r.id)).toEqual(["o/r#2"])
    expect(out?.related_resources).toEqual([])
    expect(out?.related_by_type).toEqual({})
  })

  it("counts the related resources that survive, not the ones it started with", () => {
    const out = filterWorktreeBySources(w, "pr", [serializeResourceKey({ type: "pr", id: "o/r#3" })])
    expect(out?.related_by_type).toEqual({ pr: 1 })
  })

  it("drops a card with nothing in the set", () => {
    expect(filterWorktreeBySources(w, "pr", [])).toBeNull()
  })

  it("ignores the key set when it is null", () => {
    const out = filterWorktreeBySources(w, "pr", null)
    expect(out?.focus_resources.map((r) => r.id)).toEqual(["o/r#1", "o/r#2"])
    expect(out?.related_by_type).toEqual({ pr: 1 })
  })

  it("matches an id that needs percent-encoding", () => {
    const out = filterWorktreeBySources(wt({ focus_resources: [res("slack", "C1:1.2")] }), "slack", [serializeResourceKey({ type: "slack", id: "C1:1.2" })])
    expect(out?.focus_resources).toHaveLength(1)
  })

  it("drops no card for task, mine or link", () => {
    for (const t of ["task", "mine", "link"]) {
      expect(filterWorktreeBySources(w, t, [])).toBe(w)
    }
  })
})
