import { Group } from "@mantine/core"
import type { AllResourceDTO, ResourceDTO } from "../../api/types"
import type { PageFilters } from "../../hooks/usePageFilters"
import { UnreadOnlyToggle } from "../UnreadOnlyToggle"
import { SeeEverythingLink } from "../search/SeeEverythingLink"
import { FiltersMenu } from "./FiltersMenu"

/**
 * Unreads only, the Filters button and the way to clear them, in one place so
 * both pages get the same order and the same narrow-viewport wrapping: the
 * row wraps rather than shrinking any control to an icon, and the clear link
 * drops to its own line once filters are on.
 */
export function FiltersBar({ filters, all, unreadOnly, setUnreadOnly, hasUnread, canArchive, resourceSelected }: {
  filters: PageFilters
  all: (AllResourceDTO | ResourceDTO)[]
  unreadOnly: boolean
  setUnreadOnly: (v: boolean) => void
  hasUnread: boolean
  canArchive?: boolean
  resourceSelected?: boolean
}) {
  return (
    <Group gap="sm" wrap="wrap" align="center">
      <UnreadOnlyToggle value={unreadOnly} onChange={setUnreadOnly} hasUnread={hasUnread} />
      <FiltersMenu filters={filters} all={all} canArchive={canArchive} resourceSelected={resourceSelected} />
      {filters.active && <span><SeeEverythingLink /></span>}
    </Group>
  )
}
