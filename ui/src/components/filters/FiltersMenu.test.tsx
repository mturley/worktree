import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { render, cleanup, screen, fireEvent } from "@testing-library/react"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { FiltersMenu } from "./FiltersMenu"
import { NarrowingContext } from "../search/NarrowingContext"
import { makeFilters } from "./testFilters"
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
  it("heads three sections by what they narrow", async () => {
    wrap(<FiltersMenu filters={prOn} all={[]} canArchive />)
    await open()
    for (const h of ["Worktrees, activity and resources", "Activity", "Resources"]) {
      expect(screen.getByText(h)).toBeInTheDocument()
    }
  })

  it("renders all three headings with nothing selected, each with its own type buttons", async () => {
    wrap(<FiltersMenu filters={makeFilters()} all={[]} />)
    await open()
    for (const h of ["Worktrees, activity and resources", "Activity", "Resources"]) {
      expect(screen.getByText(h)).toBeInTheDocument()
    }
    for (const n of ["GitHub", "Jira", "Slack", "Tasks", "My Stuff"]) {
      expect(screen.getByRole("button", { name: n })).toBeInTheDocument()
    }
  })

  it("puts the resource subfilters under the first heading, before Activity", async () => {
    wrap(<FiltersMenu filters={prOn} all={[]} />)
    await open()
    const subs = screen.getByTestId("resource-subfilters")
    const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(screen.getByText("Worktrees, activity and resources"), subs)).toBe(true)
    expect(follows(subs, screen.getByText("Activity"))).toBe(true)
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
    expect(screen.getByRole("switch", { name: "Humans only" })).toBeInTheDocument()
    expect(screen.getByTestId("resource-subfilters")).toBeInTheDocument()
  })

  it("edits the filter state: a subfilter and Humans only", async () => {
    const filters = makeFilters({ type: "pr", active: true, count: 1 })
    wrap(<FiltersMenu filters={filters} all={[]} />)
    await open()
    fireEvent.click(screen.getByRole("button", { name: "Merged" }))
    expect(filters.setSub).toHaveBeenCalledWith({ ...EMPTY_FILTER, prStates: ["MERGED"] })
    fireEvent.click(screen.getByRole("switch", { name: "Humans only" }))
    expect(filters.setHumansOnly).toHaveBeenCalledWith(true)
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
