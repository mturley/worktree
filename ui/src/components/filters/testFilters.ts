import { vi } from "vitest"
import { EMPTY_FILTER } from "../../lib/resourceListFilter"
import type { PageFilters } from "../../hooks/usePageFilters"

/** A PageFilters value with spy setters, for the components that only read and call it. */
export function makeFilters(over: Partial<PageFilters> = {}): PageFilters {
  return {
    type: null, setType: vi.fn(), sub: EMPTY_FILTER, setSub: vi.fn(), cats: [], setCats: vi.fn(),
    humansOnly: false, setHumansOnly: vi.fn(), mineOnly: false, setMineOnly: vi.fn(), archived: false, setArchived: vi.fn(),
    feedTypes: [], eventTypes: [], subActive: false, active: false, count: 0, clear: vi.fn(),
    ...over,
  }
}
