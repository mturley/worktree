import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen, within } from "@testing-library/react"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { setViewport } from "../testing/viewport"
import { api } from "../api/client"
import { HomeHeader } from "./HomeHeader"

afterEach(cleanup)
afterEach(() => vi.restoreAllMocks())

const wrap = () => {
  vi.spyOn(api, "cmux").mockResolvedValue({ available: true })
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <HomeHeader search={<input aria-label="Search" />} />
      </MantineProvider>
    </QueryClientProvider>,
  )
}

describe("HomeHeader layering", () => {
  it("sits at the app chrome layer, like the sticky headers, so content tooltips pass under it", () => {
    setViewport("wide")
    wrap()
    const h = screen.getByTestId("home-header")
    expect(h.style.position).toBe("relative")
    expect(h.style.zIndex).toBe("var(--mantine-z-index-app)")
    expect(h.style.background).toBe("var(--mantine-color-body)")
  })

  // Narrow, nothing scrolls under this header — it is not sticky and there
  // are no scrolling columns — so the stacking context buys nothing and
  // costs the search dropdown, which renders inside it and would be capped
  // at this layer, under the recents strip above.
  it("makes no stacking context when narrow, so the search dropdown is not capped under the strip", () => {
    setViewport("narrow")
    wrap()
    const h = screen.getByTestId("home-header")
    expect(h.style.position).toBe("")
    expect(h.style.zIndex).toBe("")
  })
})

describe("HomeHeader", () => {
  it("holds the logo, search, the follow-cmux toggle and settings", async () => {
    setViewport("wide")
    wrap()
    const h = screen.getByTestId("home-header")
    expect(within(h).getByRole("heading", { name: "Worktrees" })).toBeInTheDocument()
    expect(within(h).getByLabelText("Search")).toBeInTheDocument()
    expect(await within(h).findByRole("switch", { name: "Follow cmux" })).toBeInTheDocument()
    expect(within(h).getByRole("button", { name: "Settings" })).toBeInTheDocument()
    // Unreads only lives with the activity feed's toggles now.
    expect(within(h).queryByRole("switch", { name: "Unreads only" })).toBeNull()
  })

  it("ends with refresh, logs and settings, in that order", () => {
    setViewport("wide")
    wrap()
    const actions = within(screen.getByTestId("home-header")).getByTestId("header-actions")
    expect(within(actions).getAllByRole("button").map((b) => b.getAttribute("aria-label")))
      .toEqual(["Refresh watchers", "Watcher logs", "Settings"])
  })

  it("puts the toggles on a second, full-width row when narrow", async () => {
    setViewport("narrow")
    wrap()
    const h = screen.getByTestId("home-header")
    const settings = within(h).getByRole("button", { name: "Settings" })
    const follow = await within(h).findByRole("switch", { name: "Follow cmux" })
    expect(settings.compareDocumentPosition(follow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The toggles' row is its own direct child of the header, not the search row.
    const row = Array.from(h.children).find((c) => c.contains(follow)) as HTMLElement
    expect(row.contains(settings)).toBe(false)
    expect(row.contains(within(h).getByLabelText("Search"))).toBe(false)
    expect(row.style.width).toBe("100%")
  })
})
