/**
 * The project's canonical resource type order. Known types first, in this
 * sequence, so a list of mixed types reads the same way everywhere it is
 * shown; anything else follows, alphabetically.
 */
const TYPE_ORDER = ["pr", "jira", "slack"]

function rank(type: string): number {
  const i = TYPE_ORDER.indexOf(type)
  return i >= 0 ? i : TYPE_ORDER.length
}

/**
 * Resources sorted into the canonical type order: PRs, then Jira issues,
 * then Slack threads, then unknown types alphabetically. Stable within a
 * type, so the caller's own order (the server's, usually) survives.
 */
export function byTypeOrder<T extends { type: string }>(rs: readonly T[]): T[] {
  return [...rs].sort((a, b) => {
    const ra = rank(a.type)
    const rb = rank(b.type)
    if (ra !== rb) return ra - rb
    // Both unknown: alphabetical. Both the same known type: unchanged.
    return ra === TYPE_ORDER.length ? a.type.localeCompare(b.type) : 0
  })
}

/**
 * DEPRECATED, removed with its last caller in the next commit: the worktree
 * card's old per-type related line ("2 related Slack threads, 1 related Jira
 * issue"), replaced by CollapsedResourceRow's count plus icons.
 */
export function relatedSummary(relatedByType: Record<string, number> | undefined): string {
  const byType = relatedByType ?? {}
  const labels: Record<string, [string, string]> = {
    pr: ["PR", "PRs"],
    jira: ["Jira issue", "Jira issues"],
    slack: ["Slack thread", "Slack threads"],
  }
  const types = byTypeOrder(Object.keys(byType).filter((t) => byType[t] > 0).map((type) => ({ type })))
  return types
    .map(({ type }) => {
      const n = byType[type]
      const known = labels[type]
      const label = known ? (n === 1 ? known[0] : known[1]) : n === 1 ? type : `${type}s`
      return `${n} related ${label}`
    })
    .join(", ")
}
