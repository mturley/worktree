import { useSyncExternalStore } from "react"

/** Where the recents strip leaves the page: see `useRecentsStripChrome`. */
export interface RecentsStripChrome {
  /** False while the strip hides itself (fewer than two worktree entries). */
  shown: boolean
  /** The strip's measured height in px, 0 while it is hidden. */
  height: number
}

const HIDDEN: RecentsStripChrome = { shown: false, height: 0 }

let chrome: RecentsStripChrome = HIDDEN
const listeners = new Set<() => void>()

/**
 * Published by the strip itself, which is the only thing that knows whether
 * it is showing and how tall it came out.
 */
export function setRecentsStripChrome(next: RecentsStripChrome): void {
  if (next.shown === chrome.shown && next.height === chrome.height) return
  chrome = next
  listeners.forEach((l) => l())
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

/**
 * The current value, without subscribing: for anything outside React, and
 * for asserting *when* the strip publishes (its measurement is a layout
 * effect, so the value is there in the same commit that renders the strip —
 * see RecentsStrip).
 */
export function recentsStripChrome(): RecentsStripChrome {
  return chrome
}

function snapshot(): RecentsStripChrome {
  return recentsStripChrome()
}

/**
 * The strip is app chrome rendered from `App.tsx`, above every page, but the
 * worktree detail page has to know about it twice over: its own sticky header
 * stacks underneath the strip (and `headerHeight` drives every inset on the
 * page), and the back-home link belongs to whichever of the two is actually
 * there. The strip is a singleton, so it publishes both facts here rather
 * than a context being threaded through everything in between — and, since
 * the hide rule flips as you navigate, this is a live subscription, never a
 * value read once.
 */
export function useRecentsStripChrome(): RecentsStripChrome {
  return useSyncExternalStore(subscribe, snapshot)
}
