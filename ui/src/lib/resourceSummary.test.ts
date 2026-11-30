import { describe, it, expect } from "vitest"
import { byTypeOrder } from "./resourceSummary"

const r = (type: string, id: string) => ({ type, id })

describe("byTypeOrder", () => {
  it("puts the known types in the canonical order", () => {
    const got = byTypeOrder([r("slack", "s1"), r("pr", "p1"), r("jira", "j1")])
    expect(got.map((x) => x.type)).toEqual(["pr", "jira", "slack"])
  })

  it("puts unknown types last, alphabetically", () => {
    const got = byTypeOrder([r("zeta", "z1"), r("gitlab", "g1"), r("pr", "p1")])
    expect(got.map((x) => x.type)).toEqual(["pr", "gitlab", "zeta"])
  })

  it("keeps the given order within one type", () => {
    const got = byTypeOrder([r("jira", "j2"), r("jira", "j1"), r("pr", "p1")])
    expect(got.map((x) => x.id)).toEqual(["p1", "j2", "j1"])
  })

  it("leaves the caller's array alone", () => {
    const input = [r("slack", "s1"), r("pr", "p1")]
    byTypeOrder(input)
    expect(input.map((x) => x.type)).toEqual(["slack", "pr"])
  })
})
