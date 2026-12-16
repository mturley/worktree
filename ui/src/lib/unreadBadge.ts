import type { WorktreeSummary } from "../api/types"

export interface UnreadBadge {
  /** Whether ANY worktree has activity the user has not seen. */
  unread: boolean
  /**
   * Unread events across every worktree. Normally non-zero while `unread` is
   * true; 0 only for an older cached response that predates Slack counts.
   */
  count: number
}

/**
 * The app-wide unread state, as the tab has to say it.
 *
 * Summed from `has_unread`/`unread_count` on the worktree list rather than
 * from resources: `has_unread` covers RELATED resources too, which the
 * summary's `focus_resources` do not carry (see WorktreeSummary).
 *
 * A worktree's count only counts when `has_unread` says so. An older cached
 * response omits `has_unread` entirely, and trusting a stale `unread_count`
 * beside it would flash the tab for a worktree the server no longer calls
 * unread.
 */
export function unreadBadge(worktrees: WorktreeSummary[] | undefined): UnreadBadge {
  // Array.isArray, not `?? []`: the list is null on the wire when Go marshals
  // an empty slice, and the query holds whatever the server sent. This runs on
  // every render of the whole app, so a bad shape here blanks the UI.
  if (!Array.isArray(worktrees)) return { unread: false, count: 0 }
  let unread = false
  let count = 0
  for (const w of worktrees) {
    if (!w.has_unread) continue
    unread = true
    count += w.unread_count ?? 0
  }
  return { unread, count }
}

/**
 * Whether any worktree OTHER than `path` has unread activity — the details
 * page's header logo flashes on this, so it says "there are unreads
 * elsewhere" rather than repeating the unread bars already on the page.
 */
export function otherUnread(worktrees: WorktreeSummary[] | undefined, path: string): boolean {
  if (!Array.isArray(worktrees)) return false
  return worktrees.some((w) => w.has_unread && w.path !== path)
}

/** The tab title with no badge on it. */
export const BASE_TITLE = "Worktree"

/**
 * The document title for a badge state: "Worktree (12 unread)".
 *
 * Spelled out rather than a bare "(12)", because this is also the macOS
 * window's title — it reads as a sentence in the Window menu and the window
 * switcher, where the favicon is too small to say anything. Unread with no
 * count (an older cached response) says just "(unread)": "(0 unread)" would
 * read as nothing to look at.
 */
export function badgeTitle({ unread, count }: UnreadBadge): string {
  if (!unread) return BASE_TITLE
  return count > 0 ? `${BASE_TITLE} (${count} unread)` : `${BASE_TITLE} (unread)`
}
