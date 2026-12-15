import { useSyncExternalStore } from "react"

let shown = false
const listeners = new Set<() => void>()

/**
 * Published by the page, which is the only thing that knows what its own Esc
 * key will do next. True means Esc would leave for the worktree list.
 */
export function setHomeEscHint(next: boolean): void {
  if (next === shown) return
  shown = next
  listeners.forEach((l) => l())
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

/** The current value, without subscribing. */
export function homeEscHint(): boolean {
  return shown
}

/**
 * Whether the Esc hint belongs beside the back-home link right now — the
 * opposite direction to `recentsStrip.ts`, and for the same reason. Esc on a
 * worktree page does whatever is nearest to hand: close the diff, return the
 * card to Notes, clear the search, deselect a resource, and only then leave.
 * The hint is shown beside whichever control does that next, so when leaving
 * is next it belongs on the back-home link — which the recents strip takes
 * over while it is showing, in another component entirely. The page
 * publishes; the strip renders it next to its own Home entry.
 */
export function useHomeEscHint(): boolean {
  return useSyncExternalStore(subscribe, homeEscHint)
}
