import { beforeEach, describe, expect, it } from "vitest"
import {
  RECENTS_CAP,
  RECENTS_KEY,
  RECENT_PINS_KEY,
  clearRecents,
  closeRecent,
  readRecents,
  reorderRecents,
  setRecentPinned,
  visitRecent,
} from "./recents"

const paths = () => readRecents().map((e) => e.path)

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearRecents()
  for (const e of readRecents()) closeRecent(e.path)
})

describe("recents store", () => {
  it("records a visit, newest first", () => {
    visitRecent("/a")
    visitRecent("/b")
    expect(paths()).toEqual(["/b", "/a"])
  })

  it("moves an existing entry to newest rather than duplicating it", () => {
    visitRecent("/a")
    visitRecent("/b")
    visitRecent("/a")
    expect(paths()).toEqual(["/a", "/b"])
  })

  it("sorts pinned entries ahead of unpinned", () => {
    visitRecent("/a")
    visitRecent("/b")
    setRecentPinned("/a", true)
    expect(readRecents().map((e) => [e.path, e.pinned])).toEqual([
      ["/a", true],
      ["/b", false],
    ])
  })

  it("evicts the least-recently-visited unpinned entry past the cap", () => {
    for (let i = 0; i <= RECENTS_CAP; i++) visitRecent(`/w${i}`)
    expect(readRecents()).toHaveLength(RECENTS_CAP)
    expect(paths()).not.toContain("/w0")
    expect(paths()).toContain(`/w${RECENTS_CAP}`)
  })

  it("never evicts a pinned entry, even past the cap", () => {
    visitRecent("/pinned")
    setRecentPinned("/pinned", true)
    for (let i = 0; i < RECENTS_CAP + 3; i++) visitRecent(`/w${i}`)
    expect(paths()).toContain("/pinned")
    expect(readRecents().filter((e) => !e.pinned)).toHaveLength(RECENTS_CAP)
  })

  it("never evicts the entry just visited, even when the cap is full of unpinned entries", () => {
    for (let i = 0; i < RECENTS_CAP; i++) visitRecent(`/w${i}`)
    // Revisiting the oldest makes it newest; a new one then evicts /w1.
    visitRecent("/w0")
    visitRecent("/new")
    expect(paths()).toContain("/w0")
    expect(paths()).toContain("/new")
    expect(paths()).not.toContain("/w1")
  })

  it("closes an entry", () => {
    visitRecent("/a")
    visitRecent("/b")
    closeRecent("/a")
    expect(paths()).toEqual(["/b"])
  })

  it("clears unpinned entries and keeps pinned ones", () => {
    visitRecent("/a")
    visitRecent("/b")
    setRecentPinned("/a", true)
    clearRecents()
    expect(paths()).toEqual(["/a"])
  })

  it("reorders entries", () => {
    visitRecent("/a")
    visitRecent("/b")
    visitRecent("/c")
    reorderRecents(["/a", "/c", "/b"])
    expect(paths()).toEqual(["/a", "/c", "/b"])
  })

  it("persists pins to localStorage and recency to sessionStorage", () => {
    visitRecent("/a")
    setRecentPinned("/a", true)
    expect(JSON.parse(window.localStorage.getItem(RECENT_PINS_KEY) ?? "null")).toEqual(["/a"])
    expect(window.localStorage.getItem(RECENTS_KEY)).toBeNull()
    const rec = JSON.parse(window.sessionStorage.getItem(RECENTS_KEY) ?? "null")
    expect(rec.map((r: { path: string }) => r.path)).toEqual(["/a"])
    expect(window.sessionStorage.getItem(RECENT_PINS_KEY)).toBeNull()
  })

  it("shows a pinned worktree this window has never visited", () => {
    window.localStorage.setItem(RECENT_PINS_KEY, JSON.stringify(["/elsewhere"]))
    visitRecent("/a")
    expect(readRecents()).toEqual([
      { path: "/elsewhere", pinned: true, visitedAt: 0 },
      expect.objectContaining({ path: "/a", pinned: false }),
    ])
  })

  it("keeps a pin whose sessionStorage recency was wiped", () => {
    visitRecent("/a")
    setRecentPinned("/a", true)
    window.sessionStorage.clear()
    expect(readRecents()).toEqual([{ path: "/a", pinned: true, visitedAt: 0 }])
  })

  it("ignores a malformed stored payload rather than throwing", () => {
    window.sessionStorage.setItem(RECENTS_KEY, "{not json")
    window.localStorage.setItem(RECENT_PINS_KEY, JSON.stringify({ a: 1 }))
    expect(readRecents()).toEqual([])
    window.sessionStorage.setItem(RECENTS_KEY, JSON.stringify([{ path: 3 }, null, { path: "/ok", visitedAt: 5 }]))
    expect(paths()).toEqual(["/ok"])
    visitRecent("/b")
    expect(paths()).toEqual(["/b", "/ok"])
  })
})
