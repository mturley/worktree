import { useSyncExternalStore } from "react"

/**
 * The "My activity only" choice: one value for every activity feed in this
 * tab, so it carries between pages. Kept in memory, not in the browser as
 * Humans only is: it is a way of looking back rather than a standing
 * preference, and left on it would hide everyone else's new activity.
 */
let mineOnly = false

const listeners = new Set<() => void>()

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

function setMineOnly(value: boolean): void {
  mineOnly = value
  listeners.forEach((l) => l())
}

/** Between tests, which share one module (test-setup.ts). */
export function resetMineOnly(): void {
  setMineOnly(false)
}

/**
 * Narrows the activity feeds to what the user did: their own GitHub, Jira and
 * Slack events, and the task events they made themselves. Filtered on the
 * server (see useTimeline), and a filter like Humans only.
 */
export function useMineOnly(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribe, () => mineOnly)
  return [value, setMineOnly]
}
