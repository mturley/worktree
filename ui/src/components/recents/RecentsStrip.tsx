import { useMemo } from "react"
import { Anchor, Button, Group } from "@mantine/core"
import { IconChevronLeft } from "@tabler/icons-react"
import { DndContext, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core"
import { SortableContext, arrayMove, horizontalListSortingStrategy } from "@dnd-kit/sortable"
import { Link, useLocation } from "wouter"
import { useWorktrees } from "../../hooks/useWorktrees"
import { clearRecents, reorderRecents, useRecents } from "../../lib/recents"
import { Logo } from "../Logo"
import { RecentEntryView } from "./RecentEntry"

const WORKTREE_PREFIX = "/worktree/"

/** The worktree path a location names, or undefined off a worktree page. */
function activePath(location: string): string | undefined {
  if (!location.startsWith(WORKTREE_PREFIX)) return undefined
  const raw = location.slice(WORKTREE_PREFIX.length).split(/[?#]/)[0].split("/")[0]
  try {
    return decodeURIComponent(raw)
  } catch {
    return undefined
  }
}

/**
 * The recents strip: Home, then the worktrees visited in this window, pinned
 * first. Navigating to a worktree focuses its entry rather than repurposing
 * another. Renders nothing until two worktrees are listed, so with one it
 * stays out of the way. Sticky, because it is primary navigation.
 *
 * Home carries the back link and the "unreads elsewhere" flash that the
 * detail header's logo used to.
 */
export function RecentsStrip() {
  const [location] = useLocation()
  const recents = useRecents()
  const worktrees = useWorktrees().data
  const sensors = useSensors(
    // A few pixels of travel first, so a plain click still follows the link.
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  )

  // A pinned worktree that is gone would navigate nowhere, so it is skipped
  // (the store keeps the pin) and does not count toward the two.
  const entries = useMemo(() => {
    const byPath = new Map(Array.isArray(worktrees) ? worktrees.map((w) => [w.path, w]) : [])
    return recents.flatMap((r) => {
      const worktree = byPath.get(r.path)
      return worktree ? [{ worktree, pinned: r.pinned }] : []
    })
  }, [recents, worktrees])

  if (entries.length < 2) return null

  const active = activePath(location)
  const paths = entries.map((e) => e.worktree.path)
  const hasUnpinned = entries.some((e) => !e.pinned)

  function onDragEnd({ active: a, over }: DragEndEvent) {
    if (!over || a.id === over.id) return
    const from = paths.indexOf(String(a.id))
    const to = paths.indexOf(String(over.id))
    if (from < 0 || to < 0) return
    reorderRecents(arrayMove(paths, from, to))
  }

  return (
    <Group
      component="nav"
      aria-label="Recent worktrees"
      gap="xs"
      wrap="nowrap"
      px="md"
      py={4}
      style={{
        position: "sticky",
        top: 0,
        zIndex: 20,
        background: "var(--mantine-color-body)",
        borderBottom: "1px solid var(--mantine-color-default-border)",
      }}
    >
      <Anchor
        component={Link}
        href="/"
        aria-label="All worktrees"
        underline="never"
        className="back-home"
        style={{ display: "flex", alignItems: "center", flex: "none" }}
      >
        <IconChevronLeft size={16} />
        <Logo size={24} exceptPath={active} />
      </Anchor>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={paths} strategy={horizontalListSortingStrategy}>
          <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flex: "0 1 auto" }}>
            {entries.map((e) => (
              <RecentEntryView
                key={e.worktree.path}
                worktree={e.worktree}
                pinned={e.pinned}
                active={e.worktree.path === active}
              />
            ))}
          </Group>
        </SortableContext>
      </DndContext>
      {hasUnpinned && (
        <Button size="compact-xs" variant="subtle" color="gray" style={{ flex: "none" }} onClick={clearRecents}>
          Clear recents
        </Button>
      )}
    </Group>
  )
}
