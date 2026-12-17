import { ActionIcon, Anchor, Box, Group, Kbd, Stack, Text, Tooltip } from "@mantine/core"
import { IconPin, IconPinFilled, IconX } from "@tabler/icons-react"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { Link } from "wouter"
import { useCmuxMatches } from "../../api/cmux"
import type { WorktreeSummary } from "../../api/types"
import { worktreeName } from "../../lib/homeWorktree"
import { markStripNavigation, setRecentPinned } from "../../lib/recents"
import { unreadBadge } from "../../lib/unreadBadge"
import { CmuxWorkspaceTitles } from "../CmuxWorkspaceHeader"
import { UnreadBadge } from "../UnreadBadge"
import { WorktreeGlyph } from "../WorktreeGlyph"
import { WorktreePreview } from "../WorktreeName"

export const ENTRY_MAX_WIDTH = 300

/**
 * The width of an entry's trailing slot: the pin and close buttons, and the
 * Cmd+number hint that stands in for them while Cmd is held. Exactly two
 * `size="xs"` ActionIcons (18px each), stated here because the hint has to
 * match it — the whole point of swapping one for the other in a fixed slot is
 * that no entry changes width, so the strip never shifts under the pointer
 * as the key goes down.
 */
export const ENTRY_ACTIONS_WIDTH = 36

/**
 * One worktree in the strip, headed the way the detail page heads itself: the
 * cmux workspace, with the worktree name stepping down beneath it — and
 * standing alone, full size, outside cmux. An unread count, and pin and close
 * buttons. It is a worktree, not a location, so the link is always the bare
 * worktree page.
 *
 * Both lines truncate rather than wrap, since an entry is two lines whatever
 * its titles are. `lineClamp` only ellipsizes what can shrink, so this
 * wrapper, the link, the stack and the label's own group all carry
 * `minWidth: 0`, and the wrapper is capped at ENTRY_MAX_WIDTH. Hovering shows
 * the full names, the same card a task's worktree link opens.
 *
 * The buttons appear on hover (`.recent-entry` in theme.css), so at rest the
 * names get that width instead. They keep their space either way, so nothing
 * shifts when they arrive, and `:focus-within` brings them back for the
 * keyboard. A PINNED entry keeps its pin showing throughout: the pin is state
 * rather than an action, and state you have to hover to see is state the strip
 * is not telling you.
 *
 * Closing is the strip's to do, not this entry's: closing the active entry
 * also moves to its neighbour, and only the strip knows the order.
 *
 * While Cmd is held (`hotkey`) the entry's Cmd+number takes the buttons'
 * place in the same fixed-width slot, so the shortcuts can be read off the
 * strip without it growing sideways or any tab moving. A pinned entry's pin
 * goes with them for that moment: the number is the more useful thing to know
 * while the key that uses it is down.
 */
export function RecentEntryView({
  worktree,
  pinned,
  active,
  onClose,
  hotkey,
}: {
  worktree: WorktreeSummary
  pinned: boolean
  active: boolean
  onClose: () => void
  /** The entry's Cmd+number, shown in place of the buttons while Cmd is held. */
  hotkey?: number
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
      className="recent-entry"
      gap={2}
      wrap="nowrap"
      data-active={active || undefined}
      data-pinned={pinned || undefined}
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
      <WorktreePreview path={path}>
        <Anchor
          component={Link}
          href={`/worktree/${encodeURIComponent(path)}`}
          underline="never"
          c="inherit"
          aria-current={active ? "page" : undefined}
          // Clicking a tab must not slide that tab out from under the
          // pointer, so the visit this navigation causes holds its place.
          // Arriving any other way — a cmux switch, a notification, a link —
          // still moves the entry to the left.
          onClick={() => markStripNavigation(path)}
          style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: "0 1 auto" }}
        >
          <Stack gap={0} style={{ minWidth: 0 }}>
            <CmuxWorkspaceTitles path={path} overflow="truncate" max={1} order={6} />
            <Text
              size={hasWorkspace ? "xs" : "sm"}
              c={hasWorkspace ? "dimmed" : undefined}
              fw={hasWorkspace ? undefined : 500}
              lineClamp={1}
              style={{ minWidth: 0 }}
            >
              <WorktreeGlyph />
              <span>{name}</span>
            </Text>
          </Stack>
          <UnreadBadge unread={unread} count={count} />
        </Anchor>
      </WorktreePreview>
      {hotkey !== undefined ? (
        /*
          The hint is decorative — the entry's accessible name is its
          worktree, and a number read out after it would say nothing about
          where the link goes. It replaces the buttons rather than joining
          them because the strip must not grow sideways: entries already
          scroll within it on a narrow window.
        */
        <Box
          aria-hidden="true"
          style={{
            display: "flex",
            flex: "none",
            width: ENTRY_ACTIONS_WIDTH,
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          {/*
            Tighter than a stock xs Kbd, which at its own padding would not
            fit two glyphs into the slot. Non-breaking space-free and nowrap:
            "⌘" and the digit are one key, not two words.
          */}
          <Kbd size="xs" style={{ paddingInline: 4, fontSize: 10, lineHeight: 1.5, whiteSpace: "nowrap" }}>
            ⌘{hotkey}
          </Kbd>
        </Box>
      ) : (
      <Box className="recent-entry-actions" style={{ display: "flex", flex: "none", width: ENTRY_ACTIONS_WIDTH }}>
        <Tooltip label={pinned ? "Unpin" : "Pin"} openDelay={300} withinPortal>
          <ActionIcon
            className="recent-entry-pin"
            size="xs"
            variant="subtle"
            color="gray"
            aria-label={`${pinned ? "Unpin" : "Pin"} ${name}`}
            onClick={() => setRecentPinned(path, !pinned)}
          >
            {pinned ? <IconPinFilled size={12} /> : <IconPin size={12} />}
          </ActionIcon>
        </Tooltip>
        <Tooltip label="Close" openDelay={300} withinPortal>
          <ActionIcon
            size="xs"
            variant="subtle"
            color="gray"
            aria-label={`Close ${name}`}
            onClick={onClose}
          >
            <IconX size={12} />
          </ActionIcon>
        </Tooltip>
      </Box>
      )}
    </Group>
  )
}
