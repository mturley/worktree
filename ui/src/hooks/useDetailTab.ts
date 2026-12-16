import { useEffect, useState } from "react"
import { useCmux } from "../api/cmux"
import { useFollowCmux } from "./useFollowCmux"

export type DetailTab = "notes" | "env" | "code" | "cmux"

export function isDetailTab(v: string | null): v is DetailTab {
  return v === "notes" || v === "env" || v === "code" || v === "cmux"
}

/**
 * The tab last chosen while following cmux, remembered across worktrees.
 *
 * In sessionStorage rather than component state because the detail page is
 * remounted for each worktree (the route is keyed by path), so a cmux-driven
 * switch would drop anything a component held. Per browser tab, and surviving
 * that tab's reload, for the same reasons as the follow flag itself
 * (useFollowCmux).
 */
export const FOLLOW_CMUX_TAB_KEY = "worktree.followCmuxTab"

function readFollowTab(): DetailTab | null {
  try {
    const v = window.sessionStorage.getItem(FOLLOW_CMUX_TAB_KEY)
    return isDetailTab(v) ? v : null
  } catch {
    // Storage blocked (private windows throw): opening on cmux is the
    // fallback, not an error.
    return null
  }
}

function writeFollowTab(tab: DetailTab | null): void {
  try {
    if (tab === null) window.sessionStorage.removeItem(FOLLOW_CMUX_TAB_KEY)
    else window.sessionStorage.setItem(FOLLOW_CMUX_TAB_KEY, tab)
  } catch {
    // As above: the memory is a convenience, never worth failing a click.
  }
}

/**
 * The tab a worktree's card opens on. Not remembered across worktrees: a tab
 * chosen for one worktree says nothing about the next. Landing in the diff
 * drill-down opens on Code, the tab that drill-down belongs to.
 *
 * While syncing with cmux, though, the worktree changes under the user
 * because the terminal moved, not because they asked for another page — so
 * the tab they were reading stays put (see FOLLOW_CMUX_TAB_KEY).
 *
 * It used to open on the cmux tab while syncing, on the grounds that the page
 * was then the terminal's companion. Syncing is how you move between
 * worktrees, though, so that landed you on a tab you had not asked for every
 * time you switched. Notes either way now; the cmux tab is one click.
 */
function initialTab(following: boolean, inDiff: boolean): DetailTab {
  if (inDiff) return "code"
  if (!following) return "notes"
  return readFollowTab() ?? "notes"
}

/**
 * The worktree detail page's details-card tab. Owned by the page rather than
 * the card because the tab decides where the card goes: Notes sits in the
 * resource column, the other tabs span the page under the header. The page
 * is remounted for each worktree (the route is keyed by path), so the
 * selection starts over (see initialTab) on a new worktree; holding it per
 * path as well keeps that true for any caller that does not remount.
 */
export function useDetailTab(path: string, inDiff: boolean): { tab: DetailTab; select: (next: DetailTab) => void } {
  const [following] = useFollowCmux()
  const [state, setState] = useState(() => ({ path, tab: initialTab(following, inDiff) }))
  // Adjusted during render rather than in an effect, so a new worktree's
  // first paint is already on its own tab.
  const current = state.path === path ? state : { path, tab: initialTab(following, inDiff) }
  if (current !== state) setState(current)
  const tab = current.tab
  const cmuxQuery = useCmux()
  const hasCmux = cmuxQuery.data?.available === true

  // The cmux tab only exists inside cmux; if it is selected and goes away,
  // fall back to Notes rather than showing no panel.
  const activeTab = tab === "cmux" && !hasCmux ? "notes" : tab

  // The fallback above is a per-render display computation, not a stored
  // selection: without this, `tab` itself would still say "cmux", so the
  // moment cmux reappears (a transient blip, a 5s poll) the card would jump
  // straight back to it instead of staying on Notes.
  //
  // Only once the data has actually said the tab is gone, though: before it
  // loads, a cmux tab carried over from the last worktree is waiting to be
  // shown, not missing.
  const absenceKnown = tab === "cmux" && cmuxQuery.data !== undefined
  useEffect(() => {
    if (activeTab !== tab && absenceKnown) setState({ path, tab: activeTab })
  }, [activeTab, tab, absenceKnown, path])

  // A tab is only remembered for as long as syncing lasts: with syncing off
  // each worktree starts on Notes again, so a stale memory would surprise.
  useEffect(() => {
    if (!following) writeFollowTab(null)
  }, [following])

  return {
    tab: activeTab,
    select: (next) => {
      setState({ path, tab: next })
      if (following) writeFollowTab(next)
    },
  }
}
