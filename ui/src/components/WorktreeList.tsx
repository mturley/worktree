import { Stack, Text } from "@mantine/core"
import type { WorktreeSummary } from "../api/types"
import { WorktreeCard } from "./WorktreeCard"

export function WorktreeList({
  items,
  emptyText = "No worktrees. Create one with `worktree add`.",
  listAllFocus = false,
}: {
  items: WorktreeSummary[]
  emptyText?: React.ReactNode
  /** Passed through to each card: see WorktreeCard's listAllFocus. */
  listAllFocus?: boolean
}) {
  // null: nothing at all, e.g. under a search's "0 worktrees match" line.
  if (items.length === 0) return emptyText === null ? null : <Text c="dimmed" size="sm">{emptyText}</Text>
  return (
    <Stack gap="xs">
      {items.map((w) => <WorktreeCard key={w.path} w={w} listAllFocus={listAllFocus} />)}
    </Stack>
  )
}
