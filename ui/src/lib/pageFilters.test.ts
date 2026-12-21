import { describe, expect, it } from "vitest"
import { scopeOf } from "./pageFilters"

describe("scopeOf", () => {
  it("brand types reach all three panes", () => {
    for (const t of ["pr", "jira", "slack"]) {
      expect(scopeOf(t)).toEqual({ cards: true, feed: true, resources: true })
    }
  })
  it("task reaches the feed only", () => {
    expect(scopeOf("task")).toEqual({ cards: false, feed: true, resources: false })
  })
  it("mine and link reach resource lists only", () => {
    for (const t of ["mine", "link"]) {
      expect(scopeOf(t)).toEqual({ cards: false, feed: false, resources: true })
    }
  })
  it("no type reaches everything", () => {
    expect(scopeOf(null)).toEqual({ cards: true, feed: true, resources: true })
  })
})
