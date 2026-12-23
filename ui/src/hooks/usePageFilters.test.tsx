import { act, renderHook } from "@testing-library/react"
import { useState } from "react"
import { beforeEach, describe, expect, it } from "vitest"
import type { AllResourceDTO } from "../api/types"
import { EMPTY_FILTER } from "../lib/resourceListFilter"
import { matchingKeys, usePageFilters } from "./usePageFilters"

beforeEach(() => window.localStorage.clear())

describe("usePageFilters", () => {
  it("setType clears the resource subfilters and the event categories", () => {
    const { result } = renderHook(() => usePageFilters())
    act(() => result.current.setType("pr"))
    act(() => {
      result.current.setSub({ ...EMPTY_FILTER, prStates: ["OPEN"] })
      result.current.setCats(["comments"])
    })
    expect(result.current.sub.prStates).toEqual(["OPEN"])
    expect(result.current.cats).toEqual(["comments"])
    act(() => result.current.setType("jira"))
    expect(result.current.sub).toEqual(EMPTY_FILTER)
    expect(result.current.cats).toEqual([])
  })

  it("feedTypes is empty for mine and link", () => {
    const { result } = renderHook(() => usePageFilters())
    act(() => result.current.setType("link"))
    expect(result.current.feedTypes).toEqual([])
    act(() => result.current.setType("mine"))
    expect(result.current.feedTypes).toEqual([])
  })

  it("feedTypes is [type] for pr and task", () => {
    const { result } = renderHook(() => usePageFilters())
    act(() => result.current.setType("pr"))
    expect(result.current.feedTypes).toEqual(["pr"])
    act(() => result.current.setType("task"))
    expect(result.current.feedTypes).toEqual(["task"])
  })

  it("eventTypes follows the categories of the selected type", () => {
    const { result } = renderHook(() => usePageFilters())
    act(() => result.current.setType("jira"))
    act(() => result.current.setCats(["status"]))
    expect(result.current.eventTypes).toEqual(["jira_status_change"])
  })

  it("count ignores Unreads only and counts Humans only and Include archived", () => {
    const { result } = renderHook(() => usePageFilters({ archived: [true, () => {}] }))
    expect(result.current.count).toBe(1)
    act(() => result.current.setHumansOnly(true))
    expect(result.current.count).toBe(2)
    act(() => result.current.setType("pr"))
    act(() => result.current.setSub({ ...EMPTY_FILTER, prStates: ["OPEN", "MERGED"], mine: true }))
    act(() => result.current.setCats(["ci"]))
    // type + 2 states + mine + 1 category + humans + archived
    expect(result.current.count).toBe(7)
    expect(result.current.active).toBe(true)
    expect(result.current.subActive).toBe(true)
  })

  it("My activity only counts as one filter, survives a type change, and clears", () => {
    const { result } = renderHook(() => usePageFilters())
    act(() => result.current.setMineOnly(true))
    expect(result.current.mineOnly).toBe(true)
    expect(result.current.count).toBe(1)
    expect(result.current.active).toBe(true)
    act(() => result.current.setType("jira"))
    expect(result.current.mineOnly).toBe(true)
    act(() => result.current.clear())
    expect(result.current.mineOnly).toBe(false)
    expect(result.current.active).toBe(false)
  })

  it("is inactive and archived is false when the page passes none", () => {
    const { result } = renderHook(() => usePageFilters())
    expect(result.current.archived).toBe(false)
    expect(result.current.active).toBe(false)
    expect(result.current.count).toBe(0)
  })

  it("clear resets the type, subfilters, categories, Humans only and Include archived", () => {
    const { result } = renderHook(() => {
      const [archived, setArchived] = useState(true)
      return usePageFilters({ archived: [archived, setArchived] })
    })
    act(() => result.current.setType("pr"))
    act(() => {
      result.current.setSub({ ...EMPTY_FILTER, prStates: ["OPEN"] })
      result.current.setCats(["ci"])
      result.current.setHumansOnly(true)
    })
    act(() => result.current.clear())
    expect(result.current.type).toBeNull()
    expect(result.current.sub).toEqual(EMPTY_FILTER)
    expect(result.current.cats).toEqual([])
    expect(result.current.humansOnly).toBe(false)
    expect(result.current.archived).toBe(false)
    expect(result.current.active).toBe(false)
  })
})

const pr = (id: string, state: string): AllResourceDTO => ({ type: "pr", id, state } as AllResourceDTO)
const on = { type: "pr", sub: { ...EMPTY_FILTER, prStates: ["OPEN"] }, subActive: true }

describe("matchingKeys", () => {
  it("returns null with no subfilter on", () => {
    expect(matchingKeys([pr("a", "OPEN")], { type: "pr", sub: EMPTY_FILTER, subActive: false }, false)).toBeNull()
  })
  it("returns null when the type does not reach the feed", () => {
    expect(matchingKeys([pr("a", "OPEN")], { ...on, type: "mine", sub: { ...EMPTY_FILTER, mine: true } }, false)).toBeNull()
    expect(matchingKeys(undefined, { ...on, type: "link" }, false)).toBeNull()
  })
  it("returns undefined while the resources are still loading", () => {
    expect(matchingKeys(undefined, on, false)).toBeUndefined()
  })
  it("returns null, not undefined, when the resources failed to load", () => {
    expect(matchingKeys(undefined, on, true)).toBeNull()
  })
  it("returns [] when a subfilter matches nothing", () => {
    expect(matchingKeys([pr("a", "MERGED")], on, false)).toEqual([])
    expect(matchingKeys([], on, false)).toEqual([])
  })
  it("returns the matching keys sorted, so click order is one cache entry", () => {
    expect(matchingKeys([pr("b", "OPEN"), pr("c", "MERGED"), pr("a", "OPEN")], on, false)).toEqual(["pr:a", "pr:b"])
  })
  it("percent-encodes ids with / # and :", () => {
    const slack = { type: "slack", id: "C1:123.45", channel_name: "dev" } as AllResourceDTO
    expect(matchingKeys([pr("o/r#1", "OPEN")], on, false)).toEqual(["pr:o%2Fr%231"])
    expect(matchingKeys([slack], { type: "slack", sub: { ...EMPTY_FILTER, slackChannels: ["dev"] }, subActive: true }, false))
      .toEqual(["slack:C1%3A123.45"])
  })
})
