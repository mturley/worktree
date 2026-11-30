import { describe, expect, it } from "vitest"
import type { ResourceDTO, WorktreeSummary } from "../api/types"
import { filterWorktreeBySources, matchesSources } from "./sourceFilter"

const res = (type: string, id: string) => ({ type, id, primary: true }) as ResourceDTO

const wt = (over: Partial<WorktreeSummary> = {}): WorktreeSummary => ({
  path: "/w", repo: "r", branch: "b", on_disk: true, resource_count: 0, primary_count: 0,
  latest_event_ts: "", primary_by_type: {}, related_count: 0, focus_resources: [],
  ...over,
})

describe("matchesSources", () => {
  it("treats an empty selection as every source", () => {
    expect(matchesSources("jira", [])).toBe(true)
  })
  it("matches only the selected sources", () => {
    expect(matchesSources("jira", ["jira"])).toBe(true)
    expect(matchesSources("pr", ["jira"])).toBe(false)
  })
})

describe("the Tasks source", () => {
  // Tasks are not resources: picking Tasks narrows the FEED to task events,
  // and leaves the resource lists and worktree cards whole rather than
  // emptying them (no resource has type "task").
  it("does not narrow resources", () => {
    expect(matchesSources("pr", ["task"])).toBe(true)
    const w = wt({ focus_resources: [res("pr", "1")] })
    expect(filterWorktreeBySources(w, ["task"])).toBe(w)
  })
})

describe("filterWorktreeBySources", () => {
  it("returns the worktree untouched with no selection", () => {
    const w = wt({ focus_resources: [res("pr", "1")] })
    expect(filterWorktreeBySources(w, [])).toBe(w)
  })

  it("keeps only focus resources and related counts of the selected type", () => {
    const w = wt({
      focus_resources: [res("pr", "1"), res("jira", "J-1")],
      related_by_type: { slack: 2, jira: 1 },
    })
    const out = filterWorktreeBySources(w, ["jira"])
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
    const out = filterWorktreeBySources(w, ["jira"])
    expect(out?.related_resources?.map((r) => r.id)).toEqual(["J-9"])
  })

  it("drops a worktree whose related resources are all of other types", () => {
    const w = wt({ related_count: 1, related_by_type: { slack: 1 }, related_resources: [res("slack", "s1")] })
    expect(filterWorktreeBySources(w, ["jira"])).toBeNull()
  })

  it("keeps a worktree whose only match is a related resource", () => {
    const w = wt({ focus_resources: [res("pr", "1")], related_by_type: { slack: 1 } })
    const out = filterWorktreeBySources(w, ["slack"])
    expect(out?.focus_resources).toEqual([])
    expect(out?.related_by_type).toEqual({ slack: 1 })
  })

  it("drops a worktree with nothing of the selected type", () => {
    const w = wt({ focus_resources: [res("pr", "1")], related_by_type: { jira: 0 } })
    expect(filterWorktreeBySources(w, ["jira"])).toBeNull()
  })

  it("tolerates a missing related_by_type", () => {
    expect(filterWorktreeBySources(wt({ focus_resources: [res("pr", "1")] }), ["pr"])).not.toBeNull()
    expect(filterWorktreeBySources(wt(), ["pr"])).toBeNull()
  })
})
