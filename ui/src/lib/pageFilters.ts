/**
 * The page-level Filters dropdown's type values. One single-select: picking
 * one clears the others, and none at all reaches everything.
 */
export const FILTER_TYPES = ["pr", "jira", "slack", "task", "mine", "link"] as const

/**
 * Which panes a type value reaches: pr/jira/slack the worktree cards, the
 * feed and the resource lists; task the feed only; mine and link the resource
 * lists only. No type reaches everything.
 */
export function scopeOf(type: string | null): { cards: boolean; feed: boolean; resources: boolean } {
  switch (type) {
    case null:
    case "pr":
    case "jira":
    case "slack": return { cards: true, feed: true, resources: true }
    case "task": return { cards: false, feed: true, resources: false }
    default: return { cards: false, feed: false, resources: true }
  }
}
