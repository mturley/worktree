import { Button, Group, Title } from "@mantine/core"
import { IconPrompt } from "@tabler/icons-react"
import { useState } from "react"
import { useCmux } from "../api/cmux"
import type { CmuxWorkspace } from "../api/types"
import { ACTION_MIN_WIDTH, ColorBar } from "./CmuxWorkspaceSection"
import { useCmuxSelect } from "./CmuxSwitchButton"
import { CreateWorkspaceModal } from "./CreateWorkspaceModal"
import { UnreadMarkerDot } from "./UnreadMarkerDot"

/**
 * The detail page's header splits what CmuxWorkspaceSection renders as one
 * strip: the workspace name heads the worktree name on the left, and
 * its action sits with the page's other controls on the right. Both halves
 * read the same shared cmux query, and like the section they render nothing
 * outside cmux, so the header looks as it did before cmux support.
 */
function useMatches(path: string): CmuxWorkspace[] | null {
  const cmux = useCmux()
  if (!cmux.data?.available) return null
  return cmux.data.matches?.[path] ?? []
}

export function CmuxWorkspaceTitles({
  path,
  unread = false,
  overflow = "wrap",
  max,
  order = 4,
}: {
  path: string
  unread?: boolean
  /** "wrap" (the default) lets a long title run onto more lines; "truncate" keeps it to one. */
  overflow?: "wrap" | "truncate"
  /** How many matching workspaces to render; all of them by default. */
  max?: number
  /**
   * The heading level, which is also its size. 4 by default, the page
   * headline. A host that is not the page's own heading — a recents strip
   * entry, say — passes a smaller one so more of the title fits.
   */
  order?: 4 | 5 | 6
}) {
  const matches = useMatches(path)
  if (!matches?.length) return null
  return (
    <>
      {matches.slice(0, max).map((ws, i) => (
        <Group key={ws.ref} gap={8} wrap="nowrap" style={{ minWidth: 0 }}>
          <ColorBar color={ws.color} />
          {/* The headline: the workspace is how you think about the work, so
              the worktree name steps down beneath it. It wraps rather than
              truncating because a workspace title carries status (agent
              glyphs, state) that an ellipsis would eat. A host with room for
              only one line, such as a recents strip entry, is the exception:
              it asks for "truncate" and accepts losing the tail. */}
          <Title
            order={order}
            lineClamp={overflow === "truncate" ? 1 : undefined}
            style={{ minWidth: 0, overflowWrap: overflow === "wrap" ? "anywhere" : undefined }}
          >
            {ws.title}
          </Title>
          {/* The worktree's unread dot, once, on the first headline. */}
          {unread && i === 0 && <UnreadMarkerDot label="worktree has unreads" />}
        </Group>
      ))}
    </>
  )
}

export function CmuxWorkspaceActions({ path, branch }: { path: string; branch: string }) {
  const matches = useMatches(path)
  const [createOpen, setCreateOpen] = useState(false)
  const select = useCmuxSelect()

  if (!matches) return null

  return (
    <>
      {matches.length === 0 ? (
        <Button
          size="compact-sm"
          variant="subtle"
          miw={ACTION_MIN_WIDTH}
          style={{ flex: "none" }}
          onClick={() => setCreateOpen(true)}
        >
          Create cmux workspace
        </Button>
      ) : (
        matches.map((ws) => (
          <Button
            key={ws.ref}
            size="compact-sm"
            variant="subtle"
            miw={ACTION_MIN_WIDTH}
            style={{ flex: "none" }}
            leftSection={<IconPrompt size={14} />}
            disabled={ws.selected || select.isPending}
            onClick={() => select.mutate(ws.ref)}
          >
            {ws.selected ? "Current" : "Switch cmux"}
          </Button>
        ))
      )}
      <CreateWorkspaceModal
        opened={createOpen}
        onClose={() => setCreateOpen(false)}
        path={path}
        branch={branch}
      />
    </>
  )
}
