import { ActionIcon, HoverCard, Text } from "@mantine/core"
import { IconAlertTriangle, IconArrowsExchange } from "@tabler/icons-react"
import { useLocation } from "wouter"
import { api } from "../api/client"
import { useCmux } from "../api/cmux"
import { useFollowCmux } from "../hooks/useFollowCmux"
import { emitCmuxFocus, useLastCmuxFocus } from "../lib/cmuxFocusBus"
import { worktreeName } from "../lib/homeWorktree"
import { worktreeAt } from "./CmuxFollower"
import { WorktreeGlyph } from "./WorktreeGlyph"

/**
 * Syncing with cmux, as one icon beside the header's other page-wide
 * controls: clicking it turns syncing on and off, and hovering explains what
 * it is doing right now.
 *
 * It replaced a toggle in two headers plus a banner across the top of the
 * page, which together cost a row of vertical space on every page and still
 * left phones without a control at all (the detail header dropped the toggle
 * for width). One icon in `HeaderActions` is on every page at every width,
 * and never moves.
 *
 * Yellow while cmux sits on a workspace with no worktree, naming it, so the
 * page not moving reads as intended rather than broken. That comes from the
 * last cmux focus message; a page loaded already syncing has seen none, so
 * CmuxFollower asks cmux once and records the answer without moving the tab.
 *
 * Shown while cmux is available, and also while syncing is on without it, so
 * there is always a way to turn off something still switched on — syncing
 * lives in sessionStorage and survives a reload, so without that there would
 * be none.
 */
export function CmuxSyncButton() {
  const available = useCmux().data?.available ?? false
  const [follow, setFollow] = useFollowCmux()
  const focus = useLastCmuxFocus()
  const [location] = useLocation()

  if (!available && !follow) return null

  const noWorktree = follow && focus !== null && focus.workspace_id !== "" && focus.path === ""
  const here = worktreeAt(location)
  const toggle = () => {
    const on = !follow
    setFollow(on)
    // Go where cmux already is, rather than waiting for the next switch.
    // Handed to CmuxFollower as an ordinary focus change, so the same rules
    // apply: no-op when already there, ask over unsaved edits.
    if (on) void api.cmuxFocused().then(emitCmuxFocus, () => {})
  }

  return (
    <HoverCard openDelay={200} closeDelay={100} position="bottom-end" shadow="md" withinPortal>
      <HoverCard.Target>
        <ActionIcon
          variant={follow ? "light" : "subtle"}
          color={noWorktree ? "yellow" : follow ? "blue" : "gray"}
          aria-label={follow ? "Stop syncing with cmux" : "Sync with cmux"}
          aria-pressed={follow}
          data-cmux-sync
          data-no-worktree={noWorktree || undefined}
          onClick={toggle}
        >
          {noWorktree ? <IconAlertTriangle size={18} /> : <IconArrowsExchange size={18} />}
        </ActionIcon>
      </HoverCard.Target>
      <HoverCard.Dropdown p="xs" w={320}>
        <Text size="sm" data-cmux-sync-text>
          {!follow ? (
            "Sync with cmux: switching workspaces there opens their worktrees here, and opening a worktree here switches cmux to it."
          ) : noWorktree ? (
            <>
              Synced with cmux: <WorkspaceName title={focus.title || focus.workspace_id} color={focus.color} /> has no
              worktree, staying {here !== null ? <>on <b><WorktreeGlyph />{worktreeName(here)}</b>.</> : "here."}
            </>
          ) : (
            "Synced with cmux: switching workspaces there opens their worktrees here, and opening a worktree here switches cmux to it."
          )}
        </Text>
      </HoverCard.Dropdown>
    </HoverCard>
  )
}

/** The workspace's name, after its cmux colour bar as the worktree page heads it. */
function WorkspaceName({ title, color }: { title: string; color?: string }) {
  return (
    <b style={{ whiteSpace: "nowrap" }}>
      {color && (
        <span
          aria-hidden
          style={{
            display: "inline-block",
            width: 3,
            height: "0.9em",
            borderRadius: 2,
            background: color,
            marginRight: "0.35em",
            verticalAlign: "-0.1em",
          }}
        />
      )}
      {title}
    </b>
  )
}
