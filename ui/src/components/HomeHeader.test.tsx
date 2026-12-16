import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen, within } from "@testing-library/react"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { setViewport } from "../testing/viewport"
import { api } from "../api/client"
import { HomeHeader } from "./HomeHeader"
import { setRecentsStripChrome } from "../lib/recentsStrip"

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

describe("HomeHeader and the recents strip", () => {
  afterEach(() => setRecentsStripChrome({ shown: false, height: 0 }))

  // The strip's Home entry is the same logo, so two would be on screen at
  // once; this one steps aside and the strip's carries the heading.
  it("leaves the logo to the strip while the strip is showing", () => {
    setRecentsStripChrome({ shown: true, height: 48 })
    setViewport("wide")
    wrap()
    const h = screen.getByTestId("home-header")
    expect(within(h).queryByRole("heading", { name: "Worktrees" })).toBeNull()
    expect(within(h).queryByRole("img", { name: "Worktrees" })).toBeNull()
  })

  it("keeps it while the strip is hidden", () => {
    setViewport("wide")
    wrap()
    const h = screen.getByTestId("home-header")
    expect(within(h).getByRole("heading", { name: "Worktrees" })).toBeInTheDocument()
  })
})

describe("HomeHeader", () => {
  it("holds the logo, search, cmux syncing and settings", async () => {
    setViewport("wide")
    wrap()
    const h = screen.getByTestId("home-header")
    expect(within(h).getByRole("heading", { name: "Worktrees" })).toBeInTheDocument()
    expect(within(h).getByLabelText("Search")).toBeInTheDocument()
    // Syncing is an icon in the actions group now, not a switch of its own.
    expect(await within(h).findByRole("button", { name: "Sync with cmux" })).toBeInTheDocument()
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

  // The second row existed to give the follow-cmux switch somewhere to go
  // without squeezing the search bar. Syncing is an icon in the actions
  // group now, so narrow is one row again.
  it("keeps everything on one row when narrow, syncing included", async () => {
    setViewport("narrow")
    wrap()
    const h = screen.getByTestId("home-header")
    const actions = within(h).getByTestId("header-actions")
    const sync = await within(h).findByRole("button", { name: "Sync with cmux" })
    expect(actions).toContainElement(sync)
    expect(actions).toContainElement(within(h).getByRole("button", { name: "Settings" }))
    expect(Array.from(h.children).some((c) => (c as HTMLElement).style.width === "100%")).toBe(false)
  })
})
