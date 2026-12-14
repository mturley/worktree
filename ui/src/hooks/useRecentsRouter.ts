import { useEffect } from "react"
import { useLocation } from "wouter"
import { worktreeAt } from "../components/CmuxFollower"
import { visitRecent } from "../lib/recents"

/**
 * Records every worktree the location lands on as a recents visit.
 *
 * It observes the location rather than wrapping navigate(), so it cannot miss
 * a navigation that never goes through a call site: browserNotify's
 * module-level navigate, back/forward, swipe, the steer's window.load
 * fallback, deep links and reloads. Must be called inside the Router.
 *
 * An entry is a worktree path, not a location: the effect depends on the path
 * alone, so a query-only change records nothing.
 */
export function useRecentsRouter(): void {
  const [location] = useLocation()
  const path = worktreeAt(location)
  useEffect(() => {
    if (path !== null) visitRecent(path)
  }, [path])
}
