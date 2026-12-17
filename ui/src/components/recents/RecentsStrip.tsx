import { useLayoutEffect, useMemo, useRef } from "react"
import { Anchor, Button, Group, Title } from "@mantine/core"
import { IconChevronLeft } from "@tabler/icons-react"
import { DndContext, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core"
import { SortableContext, arrayMove, horizontalListSortingStrategy } from "@dnd-kit/sortable"
import { Link, useLocation } from "wouter"
import { useIsWide } from "../../hooks/useIsWide"
import { useWorktrees } from "../../hooks/useWorktrees"
import { useBannerShown, useEscLeaves } from "../../lib/escapeHint"
import { KeyHint } from "../search/KeyHint"
import { useCmdHeld } from "../../hooks/useCmdHeld"
import { HOTKEY_ENTRIES, useRecentsHotkeys } from "../../hooks/useRecentsHotkeys"
import { clearRecents, closeRecent, markStripNavigation, reorderRecents, useRecents } from "../../lib/recents"
import { setRecentsStripChrome } from "../../lib/recentsStrip"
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
 * Whether a set of entries is worth a strip. Two is the usual bar: a single
 * entry is the page you are on, and a bar to reach it is in the way. A PIN is
 * different — the user put that tab there on purpose and expects it to stay,
 * so one pinned entry holds the strip up on its own. That is what keeps the
 * strip (and its pin) in reach after "Clear recents" sweeps everything else.
 */
function holdsPlace(entries: { pinned: boolean }[]): boolean {
  return entries.length >= 2 || entries.some((e) => e.pinned)
}

/**
 * The recents strip: Home, then the worktrees visited in this window, pinned
 * first. Navigating to a worktree focuses its entry rather than repurposing
 * another. Renders nothing until two worktrees are listed (or one is pinned,
 * see `holdsPlace`), so with a single passing visit it stays out of the way.
 * Sticky, because it is primary navigation.
 *
 * WIDE VIEWPORTS ONLY. A phone has no room for a row of tabs: the entries
 * crowd out the heading and have to be scrolled sideways, and none of what
 * makes the strip worth its height there (number keys, drag to reorder,
 * hovering a tab) is reachable. Narrow, the back link goes back to
 * `WorktreeDetailPage`'s own header, exactly as under `holdsPlace`.
 *
 * Home carries the back link and the "unreads elsewhere" flash that the
 * detail header's logo used to.
 *
 * Its height, and whether it is showing at all, are published to
 * `lib/recentsStrip` for the pages underneath: the worktree detail page
 * stacks its own sticky header below this one and cuts every inset on the
 * page from the pair's combined height.
 */
export function RecentsStrip() {
  const [location, navigate] = useLocation()
  const recents = useRecents()
  // Esc leaves only when nothing nearer to hand is left (the page says so),
  // and the HomeWorktreeBanner takes the hint ahead of this when it is up,
  // since it names where Esc goes. Exactly what the detail header used to
  // work out for its own back link, now that this carries that link.
  // Both read unconditionally: `&&` would short-circuit the second hook.
  const escLeaves = useEscLeaves()
  const homeBanner = useBannerShown()
  const escHint = escLeaves && !homeBanner
  const wide = useIsWide()
  const query = useWorktrees()
  const worktrees = query.data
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

  // On a cold load the worktree query has not answered yet. Deciding from the
  // empty list would hide the strip for that first paint and then shift the
  // whole page down when the data lands, so while the query is PENDING (not
  // failed — then the list really is all there is) this window's own visits
  // hold its place; the entries themselves arrive with the data. Visits only:
  // a pin is durable and global, so a pinned worktree that has since been
  // deleted would otherwise flash a strip on every cold load, for ever.
  const enoughEntries = query.isPending ? holdsPlace(recents.filter((r) => r.visitedAt > 0)) : holdsPlace(entries)
  const shown = wide && enoughEntries
  const stripRef = useRef<HTMLDivElement>(null)

  // The page below needs this height, and the hide rule changes it
  // mid-session, so it is measured live rather than read once. The first
  // measurement is taken here rather than left to the observer: showing or
  // hiding the strip does not resize the page's own header, so nothing else
  // would tell it to look again.
  //
  // A LAYOUT effect, so the chrome is published in the same commit that
  // renders the strip. From a passive effect the browser paints the frame in
  // between, in which the detail page still reads `{shown:false, height:0}`
  // and so draws a second back-chevron of its own and sticks its header at
  // top: 0, underneath this one. Keep the work here cheap and
  // throw-free — it runs before every paint.
  useLayoutEffect(() => {
    const el = stripRef.current
    if (!shown || !el) {
      setRecentsStripChrome({ shown: false, height: 0 })
      return
    }
    const measure = () =>
      setRecentsStripChrome({ shown: true, height: Math.round(el.getBoundingClientRect().height) })
    measure()
    if (typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [shown])
  // Leaves nothing behind for the next page, whichever reason it unmounted for.
  useLayoutEffect(() => () => setRecentsStripChrome({ shown: false, height: 0 }), [])

  /**
   * Opens an entry the way a click on its tab does: reached from inside the
   * bar, so the entry holds its place rather than jumping to the left.
   */
  function goToEntry(path: string) {
    markStripNavigation(path)
    navigate(`/worktree/${encodeURIComponent(path)}`)
  }

  const active = activePath(location)
  const paths = entries.map((e) => e.worktree.path)

  // Above the early return, as every hook must be. Only while the strip
  // shows, so the keys reach exactly the tabs on screen.
  useRecentsHotkeys(paths, active, goToEntry, shown)
  // Holding Cmd shows each tab's number in place of its buttons. Watched
  // once here rather than per entry, and only while the strip shows.
  const cmdHeld = useCmdHeld(shown)

  if (!shown) return null

  const hasUnpinned = entries.some((e) => !e.pinned)

  // Closing the active entry would otherwise leave the page on a worktree
  // with no entry, while the strip re-lays out underneath it (it may even
  // drop to one entry and hide). So move on: the entry after it, else the one
  // before, else Home. `clearRecents` deliberately does NOT do this — the
  // spec wants that collapse.
  function onClose(path: string) {
    const i = paths.indexOf(path)
    closeRecent(path)
    if (path !== active) return
    const neighbour = paths[i + 1] ?? paths[i - 1]
    if (neighbour === undefined) {
      navigate("/")
      return
    }
    // Like a click on the neighbour's own tab: it holds its place.
    goToEntry(neighbour)
  }

  function onDragEnd({ active: a, over }: DragEndEvent) {
    if (!over || a.id === over.id) return
    const from = paths.indexOf(String(a.id))
    const to = paths.indexOf(String(over.id))
    if (from < 0 || to < 0) return
    reorderRecents(arrayMove(paths, from, to))
  }

  return (
    <Group
      ref={stripRef}
      component="nav"
      aria-label="Recent worktrees"
      gap="xs"
      wrap="nowrap"
      px="md"
      py={4}
      style={{
        position: "sticky",
        top: 0,
        // ABOVE the app chrome layer, not below it: the home page's own
        // header is opaque, `position: relative` and at `--mantine-z-index-app`,
        // and narrow it scrolls with the document, so a lower strip is slid
        // over and hidden by it. Still below modals, overlays and popovers.
        zIndex: "calc(var(--mantine-z-index-app) + 1)",
        background: "var(--mantine-color-body)",
        borderBottom: "1px solid var(--mantine-color-default-border)",
      }}
    >
      {/*
        On the list itself there is nowhere to go back to, so the logo is the
        page's own heading rather than a dead link with a chevron — the
        heading the home header used to carry, which steps aside while this is
        showing so there is never a second copy of the same logo. The size is
        the detail header's, which is what it replaced.
      */}
      {active === undefined ? (
        <Title order={4} style={{ flex: "none", display: "flex", alignItems: "center" }}>
          <Logo alt="Worktrees" />
        </Title>
      ) : (
        <Anchor
          component={Link}
          href="/"
          aria-label="All worktrees"
          underline="never"
          className="back-home"
          style={{ display: "flex", alignItems: "center", flex: "none" }}
        >
          <IconChevronLeft size={16} />
          <Logo exceptPath={active} />
          {/* Esc leaves for the list, and this is that link now, so the
              page's hint comes with it (see lib/homeEscHint.ts). */}
          {escHint && (
            <span aria-hidden="true" style={{ display: "inline-flex", marginLeft: 4 }}><KeyHint>Esc</KeyHint></span>
          )}
        </Anchor>
      )}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={paths} strategy={horizontalListSortingStrategy}>
          {/*
            The entries scroll sideways within the strip when they do not
            fit — on a narrow window, 8 unpinned entries plus pins overflow —
            so Home and "Clear recents" keep their places at the ends instead
            of being pushed off the edge, reachable only by scrolling the
            whole page.
          */}
          <Group
            data-testid="recents-entries"
            gap="xs"
            wrap="nowrap"
            style={{ minWidth: 0, flex: "0 1 auto", overflowX: "auto", overflowY: "hidden" }}
          >
            {entries.map((e, i) => (
              <RecentEntryView
                key={e.worktree.path}
                worktree={e.worktree}
                pinned={e.pinned}
                active={e.worktree.path === active}
                onClose={() => onClose(e.worktree.path)}
                // Only the entries a key actually reaches: past the ninth
                // there is no number to promise, and the slot keeps the
                // buttons (the same width either way, so nothing shifts).
                hotkey={cmdHeld && i < HOTKEY_ENTRIES ? i + 1 : undefined}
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
