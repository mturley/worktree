import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { render, cleanup, screen, fireEvent, within } from "@testing-library/react"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { FiltersMenu } from "./FiltersMenu"
import { NarrowingContext } from "../search/NarrowingContext"
import { makeFilters } from "./testFilters"
import type { ResourceDTO } from "../../api/types"
import { EMPTY_FILTER } from "../../lib/resourceListFilter"

vi.mock("../../api/client", async (orig) => {
  const actual = await orig<typeof import("../../api/client")>()
  return { api: { ...actual.api, watchers: () => Promise.resolve({ watchers: [], polling: false }) } }
})

const wrap = (ui: React.ReactNode, clearAll = vi.fn()) =>
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NarrowingContext.Provider value={{ search: false, unread: false, filters: true, clearAll }}>
          {ui}
        </NarrowingContext.Provider>
      </QueryClientProvider>
    </MantineProvider>,
  )
const open = async () => {
  fireEvent.click(screen.getByRole("button", { name: /Filters|GitHub|Open/ }))
  await screen.findByRole("dialog")
}
beforeEach(() => { window.localStorage.clear() })
afterEach(cleanup)

const prOn = makeFilters({ type: "pr", active: true, count: 1 })

describe("FiltersMenu", () => {
  it("lays each control under its own heading, in order", async () => {
    const link = { type: "link" } as ResourceDTO
    wrap(<FiltersMenu filters={prOn} all={[link]} canArchive />)
    await open()
    const at = (text: string) => screen.getByText(text)
    // Scoped to the panel: the trigger is named for the selected type too.
    const btn = (name: string) => within(screen.getByRole("dialog")).getByRole("button", { name })
    const h1 = at("Worktrees, activity and resources")
    const h2 = at("Activity")
    const h3 = at("Resources")
    const humans = screen.getByRole("switch", { name: "Human activity only" })
    const archived = screen.getByRole("switch", { name: "Include archived" })
    const subs = screen.getByTestId("resource-subfilters")
    const cats = screen.getByTestId("event-type-filter")
    // The nodes in document order, which must be exactly this layout.
    const layout: Node[] = [
      h1, btn("GitHub"), btn("Jira"), btn("Slack"), subs,
      h2, btn("Tasks"), cats, humans, archived,
      h3, btn("My Stuff"), btn("Links"),
    ]
    for (let i = 1; i < layout.length; i++) {
      const after = layout[i - 1].compareDocumentPosition(layout[i]) & Node.DOCUMENT_POSITION_FOLLOWING
      expect(after, `item ${i} follows item ${i - 1}`).toBeTruthy()
    }
  })

  it("renders all three headings with nothing selected", async () => {
    wrap(<FiltersMenu filters={makeFilters()} all={[]} />)
    await open()
    for (const h of ["Worktrees, activity and resources", "Activity", "Resources"]) {
      expect(screen.getByText(h)).toBeInTheDocument()
    }
  })

  it("is one single-select across the sections: Tasks writes the same setType", async () => {
    const filters = makeFilters({ type: "pr", active: true, count: 1 })
    wrap(<FiltersMenu filters={filters} all={[]} />)
    await open()
    fireEvent.click(screen.getByRole("button", { name: "Tasks" }))
    expect(filters.setType).toHaveBeenCalledWith("task")
  })

  it("prefixes the resource subfilters 'GitHub PRs:' and the event categories 'GitHub events:'", async () => {
    wrap(<FiltersMenu filters={prOn} all={[]} canArchive />)
    await open()
    expect(screen.getByText("GitHub PRs:")).toBeInTheDocument()
    expect(screen.getByText("GitHub events:")).toBeInTheDocument()
    expect(screen.getByTestId("resource-subfilters")).toBeInTheDocument()
    expect(screen.getByTestId("event-type-filter")).toBeInTheDocument()
  })

  it("offers no subfilters until a type is selected", async () => {
    wrap(<FiltersMenu filters={makeFilters()} all={[]} canArchive />)
    await open()
    expect(screen.queryByTestId("resource-subfilters")).toBeNull()
    expect(screen.queryByTestId("event-type-filter")).toBeNull()
  })

  it("offers Include archived only with canArchive", async () => {
    const { unmount } = wrap(<FiltersMenu filters={makeFilters()} all={[]} canArchive />)
    await open()
    expect(screen.getByRole("switch", { name: "Include archived" })).toBeInTheDocument()
    unmount()
    wrap(<FiltersMenu filters={makeFilters()} all={[]} />)
    await open()
    expect(screen.queryByRole("switch", { name: "Include archived" })).toBeNull()
  })

  it("hides the event-category row while a resource is selected", async () => {
    wrap(<FiltersMenu filters={prOn} all={[]} resourceSelected />)
    await open()
    expect(screen.queryByTestId("event-type-filter")).toBeNull()
    expect(screen.queryByText("GitHub events:")).toBeNull()
  })

  it("keeps Humans only and the subfilters while a resource is selected", async () => {
    wrap(<FiltersMenu filters={prOn} all={[]} resourceSelected />)
    await open()
    expect(screen.getByRole("switch", { name: "Human activity only" })).toBeInTheDocument()
    expect(screen.getByTestId("resource-subfilters")).toBeInTheDocument()
  })

  it("edits the filter state: a subfilter and Humans only", async () => {
    const filters = makeFilters({ type: "pr", active: true, count: 1 })
    wrap(<FiltersMenu filters={filters} all={[]} />)
    await open()
    fireEvent.click(screen.getByRole("button", { name: "Merged" }))
    expect(filters.setSub).toHaveBeenCalledWith({ ...EMPTY_FILTER, prStates: ["MERGED"] })
    fireEvent.click(screen.getByRole("switch", { name: "Human activity only" }))
    expect(filters.setHumansOnly).toHaveBeenCalledWith(true)
  })

  it("spaces the button's label from a filter that has no icon", () => {
    wrap(<FiltersMenu filters={makeFilters({ mineOnly: true, active: true, count: 1 })} all={[]} />)
    expect(screen.getByRole("button", { name: "Filtered: My activity only" })).toBeInTheDocument()
  })

  it("offers My activity only, also while a resource is selected", async () => {
    const filters = makeFilters()
    wrap(<FiltersMenu filters={filters} all={[]} resourceSelected />)
    await open()
    fireEvent.click(screen.getByRole("switch", { name: "My activity only" }))
    expect(filters.setMineOnly).toHaveBeenCalledWith(true)
  })

  it("the footer's Clear filters clears without closing the panel", async () => {
    const clearAll = vi.fn()
    wrap(<FiltersMenu filters={prOn} all={[]} />, clearAll)
    await open()
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }))
    expect(clearAll).toHaveBeenCalledTimes(1)
    expect(screen.getByText("Worktrees, activity and resources")).toBeInTheDocument()
  })
})
