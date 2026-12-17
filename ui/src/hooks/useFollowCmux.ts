import { api } from "../api/client"
import { emitCmuxFocus } from "../lib/cmuxFocusBus"
import { sessionFlag } from "../lib/sessionFlag"

/**
 * "Follow cmux", per browser tab.
 *
 * sessionStorage, not localStorage: following is a role one tab plays (the
 * one beside the terminal), and every tab following at once would have them
 * all jump together. The value still survives a reload of that tab.
 */
export const FOLLOW_CMUX_KEY = "worktree.followCmuxFocus"

const flag = sessionFlag(FOLLOW_CMUX_KEY)

export const setFollowCmux = flag.set

/**
 * Turn syncing on or off the way a user control should: turning it on also
 * goes where cmux already is, rather than waiting for the next switch there.
 *
 * Shared by CmuxSyncButton and the mac app's toolbar toggle (installed on
 * `window` by useMacFollowBridge) so both do the same thing — the toolbar
 * once set the flag alone, leaving the window syncing but parked.
 *
 * The catch-up is handed to CmuxFollower as an ordinary focus change, so the
 * same rules apply: no-op when already there, ask over unsaved edits.
 */
export function startFollowCmux(on: boolean): void {
  flag.set(on)
  if (on) void api.cmuxFocused().then(emitCmuxFocus, () => {})
}

/** Whether this tab follows cmux focus. Shared by the toggle on every page. */
export function useFollowCmux(): [boolean, (value: boolean) => void] {
  return flag.use()
}
