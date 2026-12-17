import { beforeEach, describe, expect, it } from "vitest"
import {
  RECENTS_CAP,
  RECENTS_KEY,
  RECENT_PINS_KEY,
  clearRecents,
  closeRecent,
  readRecents,
  reorderRecents,
  markStripNavigation,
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
    expect(readRecents()).toHaveLength(RECENTS_CAP)
  })

  it("counts pins toward the cap, so pins leave less room for recency", () => {
    const pinned = ["/p0", "/p1", "/p2"]
    for (const p of pinned) {
      visitRecent(p)
      setRecentPinned(p, true)
    }
    for (let i = 0; i < RECENTS_CAP; i++) visitRecent(`/w${i}`)
    const entries = readRecents()
    expect(entries).toHaveLength(RECENTS_CAP)
    expect(entries.filter((e) => e.pinned).map((e) => e.path)).toEqual(pinned)
    expect(entries.filter((e) => !e.pinned)).toHaveLength(RECENTS_CAP - pinned.length)
  })

  it("keeps the worktree just visited even with the cap full of pins, and no more than that", () => {
    for (let i = 0; i < RECENTS_CAP; i++) {
      visitRecent(`/p${i}`)
      setRecentPinned(`/p${i}`, true)
    }
    expect(readRecents()).toHaveLength(RECENTS_CAP)
    // Nothing may evict the page being looked at, and nothing may unpin a
    // pin, so this one arrival takes the list one over the cap.
    visitRecent("/new")
    expect(paths()).toContain("/new")
    expect(readRecents()).toHaveLength(RECENTS_CAP + 1)
    expect(readRecents().filter((e) => e.pinned)).toHaveLength(RECENTS_CAP)
    // And it stays there: the next arrival evicts the one before it.
    visitRecent("/newer")
    expect(readRecents()).toHaveLength(RECENTS_CAP + 1)
    expect(paths()).not.toContain("/new")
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

describe("arriving from the strip itself", () => {
  // Clicking a tab must not move that tab: the entry you aimed at would slide
  // out from under the pointer. New entries still go to the left, and
  // arriving any other way — a cmux switch, a notification, a link — still
  // promotes, because that is the strip reporting where you were taken.
  it("keeps an entry in place when the visit came from a strip click", () => {
    visitRecent("/a")
    visitRecent("/b")
    visitRecent("/c")
    markStripNavigation("/a")
    visitRecent("/a")
    expect(paths()).toEqual(["/c", "/b", "/a"])
  })

  it("promotes the same entry when the visit came from anywhere else", () => {
    visitRecent("/a")
    visitRecent("/b")
    visitRecent("/c")
    visitRecent("/a")
    expect(paths()).toEqual(["/a", "/c", "/b"])
  })

  it("still records recency on a strip click, so a clicked entry is not the first evicted", () => {
    visitRecent("/old")
    for (let i = 0; i < RECENTS_CAP - 1; i++) visitRecent(`/f${i}`)
    markStripNavigation("/old")
    visitRecent("/old")
    // /old is last in ORDER but newest in recency, so the next arrival past
    // the cap evicts the oldest of the others instead.
    visitRecent("/new")
    expect(paths()).toContain("/old")
    expect(paths()).not.toContain("/f0")
  })

  it("consumes the mark once, so the next arrival promotes again", () => {
    visitRecent("/a")
    visitRecent("/b")
    markStripNavigation("/a")
    visitRecent("/a")
    expect(paths()).toEqual(["/b", "/a"])
    visitRecent("/a")
    expect(paths()).toEqual(["/a", "/b"])
  })

  it("ignores a mark left for a different path", () => {
    visitRecent("/a")
    visitRecent("/b")
    // A click that navigated nowhere (the active tab) leaves its mark; the
    // next arrival is somewhere else and must not inherit it.
    markStripNavigation("/b")
    visitRecent("/a")
    expect(paths()).toEqual(["/a", "/b"])
  })

  it("adds a new entry at the left even when the strip marked it", () => {
    visitRecent("/a")
    markStripNavigation("/new")
    visitRecent("/new")
    expect(paths()).toEqual(["/new", "/a"])
  })
})
