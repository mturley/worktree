import { useEffect } from "react"
import { useCmux } from "../api/cmux"
import { hasMacBridge, postToMac } from "../lib/macBridge"
import { startFollowCmux, useFollowCmux } from "./useFollowCmux"

/**
 * Keeps the macOS window's toolbar toggle and this page's "Follow cmux" state
 * in step, in both directions.
 *
 * The page stays the owner: the state lives in sessionStorage, which the app
 * cannot read, and sessionStorage is per document — which is per window, the
 * granularity following is defined at. So the app holds a view, refreshed on
 * mount as well as on change: its copy is a cache, and a window reloaded by
 * Cmd-R or by recovering from the offline view would otherwise leave the
 * toolbar asserting the old value.
 *
 * `available` rides along because the toolbar hides the toggle when the
 * server is not running inside cmux, as CmuxSyncButton does in the page.
 *
 * A no-op without the bridge, so nothing about a browser tab changes.
 */
export function useMacFollowBridge(): void {
  const available = useCmux().data?.available ?? false
  const [following] = useFollowCmux()

  useEffect(() => {
    if (!hasMacBridge()) return
    postToMac({ type: "cmuxFollow", available, following })
  }, [available, following])

  useEffect(() => {
    if (!hasMacBridge()) return
    // A module-level function, the same reference every render, so
    // installing it once is safe. The same one CmuxSyncButton's click calls,
    // so the toolbar toggle also lands the window on cmux's current worktree.
    const set = startFollowCmux
    window.__worktreeSetFollowCmux = set
    // Only this mount's own function, so a remount that has already installed
    // its own is not left without one (as useMacNavigateHook does).
    return () => {
      if (window.__worktreeSetFollowCmux === set) delete window.__worktreeSetFollowCmux
    }
    // Empty deps: startFollowCmux is a module-level import, so there is
    // nothing render-scoped to list.
  }, [])
}
