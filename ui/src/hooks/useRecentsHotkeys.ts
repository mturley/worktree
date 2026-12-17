import { useEffect, useRef } from "react"
import { overlayOpen } from "../lib/keyTargets"

/**
 * How many entries the number keys reach: Cmd+1 … Cmd+9.
 *
 * `RECENTS_CAP` is the same nine, pins included, so ordinarily every tab has
 * a key. The one case that runs over it — nine pins plus the worktree being
 * visited, which nothing may evict — leaves that tab to the mouse, as do pins
 * inherited from another window past nine. Deliberately NOT a browser's
 * Cmd+9-is-the-last-tab: here the numbers are shown on the tabs themselves
 * while Cmd is held, so one that meant "somewhere else entirely" would be a
 * lie on screen.
 */
export const HOTKEY_ENTRIES = 9

/**
 * The index the keys name, or null for a key this is not one of, given the
 * strip's entries in display order and which of them is active.
 *
 * Pure, and exported for its tests: the effect below is the only caller.
 *
 * Cmd+1 … Cmd+9 pick the first nine entries (see `HOTKEY_ENTRIES`; a strip
 * longer than that leaves the rest to the mouse). Ctrl+Tab rotates forward
 * through them and Ctrl+Shift+Tab back, wrapping at both ends, which is why a
 * rotation off Home (no active entry) lands on the first entry going forward
 * and the last going back.
 *
 * Ctrl as well as Cmd for the digits: in the mac app Cmd+1 is the natural
 * spelling and nothing else claims it, while Ctrl+1 costs nothing to accept
 * and is the spelling elsewhere. Shift is refused there (Cmd+Shift+1 is a
 * screenshot, not a tab) but required for the backward rotation.
 */
export function hotkeyTarget(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  count: number,
  activeIndex: number,
): number | null {
  if (e.altKey) return null
  if (count === 0) return null
  if (e.key === "Tab") {
    // Ctrl, and only Ctrl: Cmd+Tab is the app switcher's.
    if (!e.ctrlKey || e.metaKey) return null
    const step = e.shiftKey ? -1 : 1
    // Off a worktree page there is no entry to rotate from, so the forward
    // key opens the first entry and the backward key the last.
    const from = activeIndex < 0 ? (step > 0 ? -1 : 0) : activeIndex
    return (from + step + count) % count
  }
  if (e.shiftKey) return null
  // Exactly one of the two: Cmd+Ctrl+3 is neither spelling.
  if (e.metaKey === e.ctrlKey) return null
  const n = Number(e.key)
  if (!Number.isInteger(n) || n < 1 || n > HOTKEY_ENTRIES) return null
  // A number past the end of the strip does nothing rather than falling back
  // to the last entry: Cmd+7 with four tabs open means a tab that is not
  // there, and no tab is showing a ⌘7 to suggest otherwise.
  return n <= count ? n - 1 : null
}

/**
 * The recents strip's keyboard: Cmd+1 … Cmd+8 focus a tab and Ctrl+Tab
 * rotates through them (see `hotkeyTarget` for the mapping). `paths` is the
 * strip's entries in display order and `active` the worktree the page is on,
 * if any.
 *
 * Registered only while the strip is showing, so the keys reach exactly the
 * tabs on screen.
 *
 * Unlike the page's letter keys these DO work while typing: they carry a
 * modifier, so they cannot be meant as text. They stand aside for an open
 * modal, menu or listbox, which owns the keyboard — and navigating out from
 * under a modal would leave it floating over a different page.
 *
 * **Browsers keep Cmd+1 and Ctrl+Tab for their own tabs** and a page cannot
 * take them back, so in a browser tab these are the mac app's keys in
 * practice; the strip's clicks are the way there. Nothing in `AppMenu.swift`
 * claims them, so the app's web view sees them.
 */
export function useRecentsHotkeys(
  paths: readonly string[],
  active: string | undefined,
  go: (path: string) => void,
  enabled: boolean,
): void {
  // The handler is registered once per enablement, not per keystroke's worth
  // of changing entries: a strip whose tabs move (a drag, a visit, an unread
  // badge) must not drop and re-add a document listener on every render.
  const state = useRef({ paths, active, go })
  state.current = { paths, active, go }

  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return
      const { paths, active, go } = state.current
      const target = hotkeyTarget(e, paths.length, active === undefined ? -1 : paths.indexOf(active))
      if (target === null) return
      if (overlayOpen()) return
      e.preventDefault()
      const path = paths[target]
      // Already there: the key is spent, but a navigation to the page you are
      // on would be a reload of it.
      if (path !== active) go(path)
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [enabled])
}
