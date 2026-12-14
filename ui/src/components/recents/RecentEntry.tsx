import { ActionIcon, Anchor, Box, Group, Text } from "@mantine/core"
import { IconPin, IconPinFilled, IconX } from "@tabler/icons-react"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { Link } from "wouter"
import { useCmuxMatches } from "../../api/cmux"
import type { WorktreeSummary } from "../../api/types"
import { worktreeName } from "../../lib/homeWorktree"
import { setRecentPinned } from "../../lib/recents"
import { unreadBadge } from "../../lib/unreadBadge"
import { CmuxWorkspaceTitles } from "../CmuxWorkspaceHeader"
import { UnreadBadge } from "../UnreadBadge"

export const ENTRY_MAX_WIDTH = 220

/**
 * One worktree in the strip: its cmux workspace (or its directory name outside
 * cmux), an unread count, and pin and close buttons. It is a worktree, not a
 * location, so the link is always the bare worktree page.
 *
 * Width: the label truncates only if every flex ancestor between it and the
 * Title may shrink, so this wrapper, the link and the label's own group all
 * carry `minWidth: 0`, and the wrapper is capped at ENTRY_MAX_WIDTH.
 *
 * Closing is the strip's to do, not this entry's: closing the active entry
 * also moves to its neighbour, and only the strip knows the order.
 */
export function RecentEntryView({
  worktree,
  pinned,
  active,
  onClose,
}: {
  worktree: WorktreeSummary
  pinned: boolean
  active: boolean
  onClose: () => void
}) {
  const { path } = worktree
  const name = worktreeName(path)
  const hasWorkspace = useCmuxMatches(path).length > 0
  const { unread, count } = unreadBadge([worktree])
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: path })
  // dnd-kit's `attributes` (role=button, tabIndex) are left off: they would
  // nest interactive roles around the link. The drag is pointer-only.

  return (
    <Group
      ref={setNodeRef}
      gap={2}
      wrap="nowrap"
      data-active={active || undefined}
      {...listeners}
      style={{
        flex: "0 1 auto",
        minWidth: 0,
        maxWidth: ENTRY_MAX_WIDTH,
        padding: "2px 4px",
        borderRadius: "var(--mantine-radius-sm)",
        background: active ? "var(--mantine-color-default-hover)" : undefined,
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : undefined,
      }}
    >
      <Anchor
        component={Link}
        href={`/worktree/${encodeURIComponent(path)}`}
        underline="never"
        c="inherit"
        aria-current={active ? "page" : undefined}
        style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: "0 1 auto" }}
      >
        <CmuxWorkspaceTitles path={path} overflow="truncate" max={1} />
        {!hasWorkspace && (
          <Text size="sm" fw={500} lineClamp={1} style={{ minWidth: 0 }}>
            {name}
          </Text>
        )}
        <UnreadBadge unread={unread} count={count} />
      </Anchor>
      <Box style={{ display: "flex", flex: "none" }}>
        <ActionIcon
          size="xs"
          variant="subtle"
          color="gray"
          aria-label={`${pinned ? "Unpin" : "Pin"} ${name}`}
          onClick={() => setRecentPinned(path, !pinned)}
        >
          {pinned ? <IconPinFilled size={12} /> : <IconPin size={12} />}
        </ActionIcon>
        <ActionIcon
          size="xs"
          variant="subtle"
          color="gray"
          aria-label={`Close ${name}`}
          onClick={onClose}
        >
          <IconX size={12} />
        </ActionIcon>
      </Box>
    </Group>
  )
}
