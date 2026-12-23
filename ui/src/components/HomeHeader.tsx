import { Group, Title } from "@mantine/core"
import { Logo } from "./Logo"
import { HeaderActions } from "./HeaderActions"
import { useIsWide } from "../hooks/useIsWide"
import { useRecentsStripChrome } from "../lib/recentsStrip"

/**
 * The home page's header: what applies to the whole page — the logo, search,
 * and the HeaderActions group (refresh / watcher logs / cmux syncing /
 * Settings), with Unreads only and the Filters dropdown after the search
 * bar. Home page only; the worktree page keeps its own header.
 */
export function HomeHeader({ search, filters }: { search: React.ReactNode; filters?: React.ReactNode }) {
  const wide = useIsWide()
  const strip = useRecentsStripChrome()
  return (
    <Group
      data-testid="home-header"
      gap="md"
      wrap={wide ? "nowrap" : "wrap"}
      align="center"
      style={{
        // Wide, the app chrome layer, as the worktree page's sticky header:
        // a tooltip in the scrolling columns opens just below it (see
        // useTooltipLayer) and must pass under it, not over, as its anchor
        // scrolls up. Opaque for the same reason. Also lifts the search
        // dropdown, which lives in here, above the columns.
        //
        // Narrow, deliberately neither: this header is not sticky and the
        // page is one plain scrolling column, so nothing ever passes under
        // it and the layer buys nothing — while costing the search dropdown,
        // which renders inline in here and would be trapped in this stacking
        // context, capped at this layer and painted under the recents strip
        // sitting just above (RecentsStrip.tsx). Keeping the background
        // either way, since it is the page's own colour.
        ...(wide ? { position: "relative" as const, zIndex: "var(--mantine-z-index-app)" } : {}),
        background: "var(--mantine-color-body)",
      }}
    >
      {/* The logo stands in for the old "Worktrees" title, and keeps its name
          as the heading's accessible text — unless the recents strip is
          showing, which puts the same logo just above this header. Only one
          of the two is ever on screen, and while the strip is there its Home
          entry is the heading instead. */}
      {!strip.shown && <Title order={4} style={{ flex: "none" }}><Logo alt="Worktrees" /></Title>}
      {search}
      {filters}
      <Group ml="auto" style={{ flex: "none" }}><HeaderActions /></Group>
    </Group>
  )
}
