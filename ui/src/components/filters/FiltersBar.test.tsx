import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { render, cleanup, screen } from "@testing-library/react"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { FiltersBar } from "./FiltersBar"
import { NarrowingContext } from "../search/NarrowingContext"
import { makeFilters } from "./testFilters"
import { EMPTY_FILTER } from "../../lib/resourceListFilter"
import type { PageFilters } from "../../hooks/usePageFilters"

vi.mock("../../api/client", async (orig) => {
  const actual = await orig<typeof import("../../api/client")>()
  return { api: { ...actual.api, watchers: () => Promise.resolve({ watchers: [], polling: false }) } }
})

function bar(filters: PageFilters) {
  return render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient()}>
        <NarrowingContext.Provider value={{ search: false, unread: false, filters: filters.active, clearAll: vi.fn() }}>
          <FiltersBar filters={filters} all={[]} unreadOnly={false} setUnreadOnly={vi.fn()} hasUnread />
        </NarrowingContext.Provider>
      </QueryClientProvider>
    </MantineProvider>,
  )
}
beforeEach(() => { window.localStorage.clear() })
afterEach(cleanup)

describe("FiltersBar", () => {
  it("orders Unreads only, then Filters, then the clear link", () => {
    bar(makeFilters({ type: "pr", active: true, count: 1 }))
    const unreads = screen.getByRole("switch", { name: "Unreads only" })
    const filters = screen.getByRole("button", { name: "Filtered: GitHub" })
    const clear = screen.getByRole("button", { name: /Clear filters/ })
    const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(unreads, filters)).toBe(true)
    expect(follows(filters, clear)).toBe(true)
  })

  it("shows the clear link only while filters are on", () => {
    bar(makeFilters())
    expect(screen.queryByRole("button", { name: /Clear filters|See everything/ })).toBeNull()
  })

  it("labels the button 'Filters' with nothing on", () => {
    bar(makeFilters())
    expect(screen.getByRole("button", { name: "Filters" })).toBeInTheDocument()
  })

  it("labels the button with the lead and +N with filters on", () => {
    bar(makeFilters({
      type: "pr", sub: { ...EMPTY_FILTER, prStates: ["OPEN"] }, humansOnly: true, cats: ["ci"],
      active: true, count: 4,
    }))
    const button = screen.getByRole("button", { name: /Open/ })
    expect(button.textContent).toContain("Open")
    expect(button.textContent).toContain("+2")
  })

  it("keeps 'Filtered:' and the filter icon, and shows the type's icon not its name", () => {
    bar(makeFilters({ type: "pr", active: true, count: 1 }))
    const button = screen.getByRole("button", { name: "Filtered: GitHub" })
    expect(button.textContent).toBe("Filtered:")
    // The filter icon and the brand's, so neither is dropped once a type is on.
    expect(button.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2)
  })

  it("keeps the filter icon with several filters on, beside the lead and +N", () => {
    bar(makeFilters({
      type: "pr", sub: { ...EMPTY_FILTER, prStates: ["OPEN"] }, humansOnly: true, cats: ["ci"],
      active: true, count: 4,
    }))
    const button = screen.getByRole("button", { name: /Open/ })
    expect(button.textContent).toContain("Filtered:")
    expect(button.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2)
  })
})
