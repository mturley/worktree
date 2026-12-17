import { useSyncExternalStore } from "react"

export interface RecentEntry {
  path: string
  pinned: boolean
  visitedAt: number
}

/**
 * How many entries the strip holds, **pins included**: a pinned tab takes a
 * place like any other, because what the cap is for is the strip's width, and
 * a pin is exactly as wide as a visit. Nine, so every tab has a number key
 * (`HOTKEY_ENTRIES`).
 *
 * Eviction only ever takes an UNPINNED entry, so a strip full of pins leaves
 * no room for recency rather than quietly unpinning something. The one way
 * past the cap is deliberate: with nine pins, the worktree you are on still
 * gets a tenth tab (nothing may evict the page you are looking at), and
 * pinning that tab is a tenth pin. Pins are also global and durable, so a
 * window inherits however many were pinned elsewhere.
 */
export const RECENTS_CAP = 9
/** sessionStorage: this window's recency, `Array<{path, visitedAt}>`, in display order. */
export const RECENTS_KEY = "worktree.recents"
/** localStorage: the pinned paths, `string[]`, in display order. Global and durable. */
export const RECENT_PINS_KEY = "worktree.recentPins"

interface Visit {
  path: string
  visitedAt: number
}

// Storage can be blocked (private windows throw), so each store keeps a
// copy to fall back on and a toggle still moves. Unused while storage works.
let fallbackVisits: Visit[] = []
let fallbackPins: string[] = []
let lastVisitedAt = 0
/** How long a strip click's mark stands before it is treated as stale. */
const STRIP_NAV_MS = 2000
let stripNav: { path: string; at: number } | null = null
const listeners = new Set<() => void>()

function parse(raw: string | null): unknown {
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

function readVisits(): Visit[] {
  let raw: string | null = null
  try {
    raw = window.sessionStorage.getItem(RECENTS_KEY)
  } catch {
    return fallbackVisits
  }
  const parsed = parse(raw)
  if (!Array.isArray(parsed)) return []
  const seen = new Set<string>()
  const out: Visit[] = []
  for (const v of parsed) {
    if (typeof v !== "object" || v === null) continue
    const { path, visitedAt } = v as Record<string, unknown>
    if (typeof path !== "string" || seen.has(path)) continue
    seen.add(path)
    out.push({ path, visitedAt: typeof visitedAt === "number" ? visitedAt : 0 })
  }
  return out
}

function readPins(): string[] {
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(RECENT_PINS_KEY)
  } catch {
    return fallbackPins
  }
  const parsed = parse(raw)
  if (!Array.isArray(parsed)) return []
  return [...new Set(parsed.filter((p): p is string => typeof p === "string"))]
}

function writeVisits(visits: Visit[]): void {
  fallbackVisits = visits
  try {
    window.sessionStorage.setItem(RECENTS_KEY, JSON.stringify(visits))
  } catch {
    // fallbackVisits carries it
  }
}

function writePins(pins: string[]): void {
  fallbackPins = pins
  try {
    window.localStorage.setItem(RECENT_PINS_KEY, JSON.stringify(pins))
  } catch {
    // fallbackPins carries it
  }
}

function notify(): void {
  listeners.forEach((l) => l())
}

// useSyncExternalStore needs a stable snapshot between changes, so the merged
// list is rebuilt only when the stored text differs.
let cacheKey: string | null = null
let cacheValue: RecentEntry[] = []

/**
 * Pinned entries first (in pin order), then unpinned in this window's
 * display order. A pin with no recency here still appears, `visitedAt` 0.
 */
export function readRecents(): RecentEntry[] {
  const visits = readVisits()
  const pins = readPins()
  const key = JSON.stringify([visits, pins])
  if (key === cacheKey) return cacheValue
  const at = new Map(visits.map((v) => [v.path, v.visitedAt]))
  const pinned = new Set(pins)
  cacheValue = [
    ...pins.map((path) => ({ path, pinned: true, visitedAt: at.get(path) ?? 0 })),
    ...visits
      .filter((v) => !pinned.has(v.path))
      .map((v) => ({ path: v.path, pinned: false, visitedAt: v.visitedAt })),
  ]
  cacheKey = key
  return cacheValue
}

/**
 * Says the navigation about to happen came from clicking that path's own tab
 * in the strip, so the visit it causes records recency WITHOUT moving the
 * entry: a tab that slid out from under the pointer you just clicked is
 * jarring. Consumed once, by the next visit to that same path — a click on
 * the active tab navigates nowhere, so the mark has to expire rather than
 * wait, and a short window is enough for an in-page navigation.
 */
export function markStripNavigation(path: string): void {
  stripNav = { path, at: Date.now() }
}

function fromStrip(path: string): boolean {
  const mark = stripNav
  if (!mark || mark.path !== path) return false
  stripNav = null
  return Date.now() - mark.at < STRIP_NAV_MS
}

export function visitRecent(path: string): void {
  // Strictly increasing, so two visits in one millisecond still order.
  lastVisitedAt = Math.max(Date.now(), lastVisitedAt + 1)
  const pins = new Set(readPins())
  const held = fromStrip(path)
  const previous = readVisits()
  // Recency always updates, so a tab you keep clicking is not the first
  // evicted; only its PLACE is held. A path the strip marked but that was not
  // in the list is new, and a new tab belongs at the left like any other.
  const keepPlace = held && previous.some((v) => v.path === path)
  let visits = keepPlace
    ? previous.map((v) => (v.path === path ? { path, visitedAt: lastVisitedAt } : v))
    : [{ path, visitedAt: lastVisitedAt }, ...previous.filter((v) => v.path !== path)]
  // Evict the least-recently-visited unpinned entries, never a pinned one and
  // never the path just visited. Pinned entries COUNT toward the cap, even
  // the ones this window never visited (they are in `pins`, not in `visits`),
  // so the room left for recency is what the pins have not taken. With no
  // unpinned entry left to drop the list simply runs one over: the worktree
  // being visited keeps its tab either way.
  for (;;) {
    const unpinned = visits.filter((v) => !pins.has(v.path))
    if (pins.size + unpinned.length <= RECENTS_CAP) break
    const victims = unpinned.filter((v) => v.path !== path)
    if (victims.length === 0) break
    const victim = victims.reduce((a, b) => (b.visitedAt < a.visitedAt ? b : a))
    visits = visits.filter((v) => v !== victim)
  }
  writeVisits(visits)
  notify()
}

/** Closing removes the entry from this window and unpins it. */
export function closeRecent(path: string): void {
  writeVisits(readVisits().filter((v) => v.path !== path))
  writePins(readPins().filter((p) => p !== path))
  notify()
}

export function setRecentPinned(path: string, on: boolean): void {
  const pins = readPins().filter((p) => p !== path)
  writePins(on ? [...pins, path] : pins)
  notify()
}

/** Reorders to match `paths`; entries it does not name keep their relative order, after. */
export function reorderRecents(paths: readonly string[]): void {
  const rank = new Map(paths.map((p, i) => [p, i]))
  const byRank = <T,>(get: (t: T) => string) => (a: T, b: T) =>
    (rank.get(get(a)) ?? Infinity) - (rank.get(get(b)) ?? Infinity)
  // Array.prototype.sort is stable, so ties (both Infinity) keep their order.
  writeVisits([...readVisits()].sort(byRank((v) => v.path)))
  writePins([...readPins()].sort(byRank((p) => p)))
  notify()
}

/** Drops this window's unpinned entries. Pins are global and survive. */
export function clearRecents(): void {
  const pins = new Set(readPins())
  writeVisits(readVisits().filter((v) => pins.has(v.path)))
  notify()
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  // Pins live in localStorage, so a pin made in another window arrives as a
  // storage event. (sessionStorage is per window and never fires one here.)
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === RECENT_PINS_KEY) onChange()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener("storage", onStorage)
  }
}

export function useRecents(): RecentEntry[] {
  return useSyncExternalStore(subscribe, readRecents)
}
