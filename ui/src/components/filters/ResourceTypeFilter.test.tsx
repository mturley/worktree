import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { render, cleanup, screen, fireEvent } from "@testing-library/react"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ResourceTypeFilter } from "./ResourceTypeFilter"
import type { WatchersResponse } from "../../api/types"

const watchers = vi.fn<() => Promise<WatchersResponse>>()
vi.mock("../../api/client", async (orig) => {
  const actual = await orig<typeof import("../../api/client")>()
  return { api: { ...actual.api, watchers: () => watchers() } }
})

const wrap = (ui: React.ReactNode) =>
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        {ui}
      </QueryClientProvider>
    </MantineProvider>,
  )
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
const labels = () => screen.getAllByRole("button").map((b) => b.textContent)

beforeEach(() => watchers.mockResolvedValue({ watchers: [], polling: false }))
afterEach(() => { cleanup(); watchers.mockReset() })

describe("ResourceTypeFilter", () => {
  it("is single-select: picking Jira clears GitHub", () => {
    const onChange = vi.fn()
    wrap(<ResourceTypeFilter value="pr" onChange={onChange} />)
    fireEvent.click(screen.getByRole("button", { name: /jira/i }))
    expect(onChange).toHaveBeenCalledWith("jira")
  })

  it("clicking the active button clears to no type", () => {
    const onChange = vi.fn()
    wrap(<ResourceTypeFilter value="jira" onChange={onChange} />)
    fireEvent.click(screen.getByRole("button", { name: /jira/i }))
    expect(onChange).toHaveBeenCalledWith(null)
  })

  it("marks only the selected type as pressed", () => {
    wrap(<ResourceTypeFilter value="slack" onChange={vi.fn()} />)
    expect(screen.getByRole("button", { name: /slack/i })).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByRole("button", { name: /jira/i })).toHaveAttribute("aria-pressed", "false")
  })

  it("shows the freshness parenthetical and error mark only with showStatus", async () => {
    watchers.mockResolvedValue({
      polling: false,
      watchers: [{ name: "slack", type: "slack", last_success: minutesAgo(9), has_error: true, error_message: "token expired" }],
    })
    const { unmount } = wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} showStatus />)
    expect(await screen.findByText("(9m ago)")).toBeInTheDocument()
    expect(screen.getByLabelText("slack watcher failing")).toBeInTheDocument()
    unmount()
    wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} />)
    await screen.findByRole("button", { name: /slack/i })
    expect(watchers).toHaveBeenCalled()
    expect(screen.queryByText(/ago\)/)).toBeNull()
    expect(screen.queryByLabelText(/watcher failing/)).toBeNull()
  })

  it("shows each source's last successful run, matched by type", async () => {
    watchers.mockResolvedValue({
      polling: false,
      watchers: [{ name: "github", type: "pr", last_success: minutesAgo(3) }],
    })
    wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} showStatus />)
    expect(await screen.findByText("(3m ago)")).toBeInTheDocument()
  })

  it("says nothing for a source that has never run", async () => {
    watchers.mockResolvedValue({ polling: false, watchers: [{ name: "jira", type: "jira" }] })
    wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} showStatus />)
    await screen.findByRole("button", { name: /jira/i })
    expect(screen.queryByText(/ago\)/)).toBeNull()
  })

  it("renders the extra values after the three brand buttons", () => {
    wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} extra={["mine", "link"]} />)
    expect(labels()).toEqual(["GitHub", "Jira", "Slack", "My Stuff", "Links"])
  })

  it("reports an extra value as its own type", () => {
    const onChange = vi.fn()
    wrap(<ResourceTypeFilter value={null} onChange={onChange} extra={["task"]} />)
    fireEvent.click(screen.getByRole("button", { name: /tasks/i }))
    expect(onChange).toHaveBeenCalledWith("task")
  })

  it("omits Links when hideLink", () => {
    wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} extra={["mine", "link"]} hideLink />)
    expect(screen.queryByRole("button", { name: /links/i })).toBeNull()
    expect(screen.getByRole("button", { name: /my stuff/i })).toBeInTheDocument()
  })

  it("uses each source's official mark", () => {
    const { container } = wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} extra={["task"]} />)
    const svgs = [...container.querySelectorAll("svg")]
    expect(svgs).toHaveLength(4)
    expect(svgs[3].getAttribute("stroke")).toBe("var(--task-accent)")
    const fills = (i: number) => [...svgs[i].querySelectorAll("path")].map((p) => p.getAttribute("fill"))
    expect(fills(2)).toContain("#36C5F0")
    expect(fills(1)).toContain("#1868DB")
    expect(fills(0)).toContain("white")
  })

  it("still renders every button when the status request fails", async () => {
    watchers.mockRejectedValue(new Error("boom"))
    wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} showStatus />)
    expect(labels()).toEqual(["GitHub", "Jira", "Slack"])
  })
})

describe("ResourceTypeFilter wrapping", () => {
  it("keeps one row unless asked to wrap", () => {
    const flexWrap = (el: HTMLElement) => getComputedStyle(el.parentElement!).getPropertyValue("--group-wrap")
    const { unmount } = wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} />)
    expect(flexWrap(screen.getByRole("button", { name: /github/i }))).toBe("nowrap")
    unmount()
    wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} wrap />)
    expect(flexWrap(screen.getByRole("button", { name: /github/i }))).toBe("wrap")
  })

  it("renders exactly the listed values, in order, when given `values`", () => {
    wrap(<ResourceTypeFilter value={null} onChange={vi.fn()} values={["mine", "task"]} />)
    expect(labels()).toEqual(["My Stuff", "Tasks"])
  })
})
