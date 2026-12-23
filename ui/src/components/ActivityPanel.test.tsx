import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { useState } from "react"
import { render, cleanup, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { TaskModalProvider, useTaskModal } from "./tasks/modal/TaskModalProvider"
import type { TimelineEvent } from "../api/types"

const mocks = vi.hoisted(() => ({
  events: [] as TimelineEvent[],
  pick: null as { id: number; title: string; paths: string[] } | null,
  timelineArgs: [] as unknown[][],
}))
vi.mock("../hooks/useTimeline", () => ({
  useGlobalTimeline: (...args: unknown[]) => ({
    ...(mocks.timelineArgs.push(args), {}),
    events: mocks.events, isLoading: false, error: null, hasMore: false, loadMore: () => {}, loadingMore: false,
  }),
}))

import { useActivityPanel, type EventSelectMode } from "./ActivityPanel"
import { api } from "../api/client"
import { usePageFilters, type PageFilters } from "../hooks/usePageFilters"

function Host({ select }: { select: EventSelectMode }) {
  const activity = useActivityPanel({ unreadOnly: false, setUnreadOnly: () => {}, hasUnread: false, select })
  const { focusEvent } = useTaskModal()
  return (
    <>
      <span data-testid="focus-event">{focusEvent?.title ?? "none"}</span>
      {activity.render()}
      {activity.modals}
      <button type="button" onClick={() => activity.pickTask(mocks.pick!)}>pick task</button>
    </>
  )
}

const wrap = (select: EventSelectMode) => render(
  <QueryClientProvider client={new QueryClient()}>
    <MantineProvider><TaskModalProvider><Host select={select} /></TaskModalProvider></MantineProvider>
  </QueryClientProvider>,
)

const event: TimelineEvent = {
  id: "evt-1", ts: "2026-10-01T00:00:00Z", external_ts: "", source: "github",
  type: "pr_comment", type_label: "", title: "Looks good to me", body: "Ship the gizmo", author: "someone",
  resource_type: "pr", resource_id: "o/r#1", resource_url: "https://gh/pr/1", resource_title: "Fix the widget",
  worktrees: ["my-branch"], worktree_paths: ["/wt/foo"],
}

beforeEach(() => {
  window.history.replaceState({}, "", "/mini")
  window.localStorage.clear()
  window.sessionStorage.clear()
  mocks.events = []
  mocks.timelineArgs = []
  vi.spyOn(api, "cmux").mockResolvedValue({ available: false })
  vi.spyOn(api, "tasks").mockResolvedValue([])
  vi.spyOn(api, "allResources").mockResolvedValue([])
})
afterEach(() => vi.restoreAllMocks())
afterEach(cleanup)

describe("useActivityPanel select: details", () => {
  it("opens the event's details instead of routing to its worktree", async () => {
    mocks.events = [event]
    wrap("details")
    await userEvent.click(screen.getByText("Looks good to me"))
    const dialog = await screen.findByRole("dialog")
    // The body renders from a lazily loaded chunk.
    expect(await within(dialog).findByText("Ship the gizmo")).toBeInTheDocument()
    expect(window.location.pathname).toBe("/mini")
  })
})

describe("useActivityPanel: a task event's row", () => {
  const taskEvent = (worktree_paths: string[]): TimelineEvent => ({
    ...event, id: "task:7", source: "tasks", type: "task_created", title: "Created the task",
    resource_type: "task", resource_id: "12", resource_url: "", resource_title: "Write the docs",
    worktrees: worktree_paths.map((_, i) => `branch-${i}`), worktree_paths,
  })
  const home = (paths: string[]) => {
    window.history.replaceState({}, "", "/")
    mocks.events = [taskEvent(paths)]
    wrap("route")
  }

  // Opened in place (spec §4): the task modal over the home page, on its
  // Activity tab with the clicked event's details on top.
  for (const paths of [[], ["/wt/foo"], ["/wt/foo", "/wt/bar"]]) {
    it(`opens the task with the event over the home page (${paths.length} worktrees)`, async () => {
      home(paths)
      await userEvent.click(screen.getByText("Created the task"))
      expect(window.location.pathname).toBe("/")
      expect(window.location.search).toBe("?task=12")
      expect(screen.getByTestId("focus-event")).toHaveTextContent("Created the task")
      expect(screen.queryByText(/This task belongs to/)).not.toBeInTheDocument()
    })
  }

  it("stays on the page in details mode", async () => {
    mocks.events = [taskEvent(["/wt/foo"])]
    wrap("details")
    await userEvent.click(screen.getByText("Created the task"))
    expect(window.location.pathname).toBe("/mini")
    expect(window.location.search).toBe("?task=12")
    expect(screen.getByTestId("focus-event")).toHaveTextContent("Created the task")
  })
})

describe("useActivityPanel: a task picked in search", () => {
  const pick = async (select: EventSelectMode, paths: string[], at: string) => {
    window.history.replaceState({}, "", at)
    mocks.pick = { id: 12, title: "Write the docs", paths }
    wrap(select)
    await userEvent.click(screen.getByRole("button", { name: "pick task" }))
  }

  it("goes to its one worktree and opens there", async () => {
    await pick("route", ["/wt/foo"], "/")
    expect(window.location.pathname).toBe(`/worktree/${encodeURIComponent("/wt/foo")}`)
    expect(window.location.search).toBe("?task=12")
  })

  it("asks which of several worktrees", async () => {
    await pick("route", ["/wt/foo", "/wt/bar"], "/")
    expect(window.location.pathname).toBe("/")
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("Write the docs")).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole("button", { name: "view in foo" }))
    expect(window.location.pathname).toBe(`/worktree/${encodeURIComponent("/wt/foo")}`)
    expect(window.location.search).toBe("?task=12")
  })

  it("opens over the page when it has no worktree", async () => {
    await pick("route", [], "/")
    expect(window.location.pathname).toBe("/")
    expect(window.location.search).toBe("?task=12")
  })

  it("stays on the page in details mode", async () => {
    await pick("details", ["/wt/foo"], "/mini")
    expect(window.location.pathname).toBe("/mini")
    expect(window.location.search).toBe("?task=12")
  })
})

describe("useActivityPanel with the page's filters", () => {
  // Directly after Humans only, wherever that is.
  const afterHumansOnly = (el: HTMLElement) => {
    const names = within(el).getAllByRole("switch").map((s) => s.closest("label")?.textContent ?? s.getAttribute("aria-label") ?? (s as HTMLInputElement).labels?.[0]?.textContent)
    return names[names.indexOf("Humans only") + 1]
  }

  it("puts My activity only after Humans only, in the controls", () => {
    function Page() {
      const filters = usePageFilters()
      return useActivityPanel({ unreadOnly: false, setUnreadOnly: () => {}, hasUnread: false, select: "route", page: { filters, resourceKeys: null } }).render()
    }
    render(<QueryClientProvider client={new QueryClient()}><MantineProvider><TaskModalProvider><Page /></TaskModalProvider></MantineProvider></QueryClientProvider>)
    expect(afterHumansOnly(screen.getByTestId("activity-controls"))).toBe("My activity only")
  })

  it("puts My activity only after Humans only in the mini view's row, narrowing its feed", async () => {
    wrap("details")
    expect(afterHumansOnly(screen.getByTestId("activity-toggles"))).toBe("My activity only")
    await userEvent.click(screen.getByRole("switch", { name: "My activity only" }))
    expect(mocks.timelineArgs.at(-1)?.[7]).toBe(true)
  })

  it("leaves the toggles row out and puts Humans only and Include archived in the controls", () => {
    function Page() {
      const archived = useState(false)
      const filters = usePageFilters({ archived })
      const activity = useActivityPanel({
        unreadOnly: false, setUnreadOnly: () => {}, hasUnread: false, select: "route", archived, page: { filters, resourceKeys: null },
      })
      return activity.render()
    }
    render(<QueryClientProvider client={new QueryClient()}><MantineProvider><TaskModalProvider><Page /></TaskModalProvider></MantineProvider></QueryClientProvider>)
    expect(document.querySelector("[data-activity-toggles]")).toBeNull()
    const controls = within(screen.getByTestId("activity-controls"))
    expect(controls.getByRole("switch", { name: "Humans only" })).toBeInTheDocument()
    expect(controls.getByRole("switch", { name: "Include archived" })).toBeInTheDocument()
  })

  it("holds the feed (no fetch of the unfiltered one) while the keys are unknown, and sends nothing for none", () => {
    function Page({ keys }: { keys: string[] | null | undefined }) {
      const filters = usePageFilters()
      const activity = useActivityPanel({ unreadOnly: false, setUnreadOnly: () => {}, hasUnread: false, select: "route", page: { filters, resourceKeys: keys } })
      return activity.render()
    }
    const qc = new QueryClient()
    const wrapPage = (keys: string[] | null | undefined) => (
      <QueryClientProvider client={qc}><MantineProvider><TaskModalProvider><Page keys={keys} /></TaskModalProvider></MantineProvider></QueryClientProvider>
    )
    mocks.events = [event]
    const { rerender } = render(wrapPage(undefined))
    // Held: the hook is asked for nothing, and the panel says it is loading.
    expect(mocks.timelineArgs.at(-1)?.[6]).toEqual([])
    expect(document.querySelector(".mantine-Loader-root")).not.toBeNull()
    rerender(wrapPage([]))
    expect(mocks.timelineArgs.at(-1)?.[6]).toEqual([])
    expect(document.querySelector(".mantine-Loader-root")).toBeNull()
    rerender(wrapPage(["pr:a"]))
    expect(mocks.timelineArgs.at(-1)?.[6]).toEqual(["pr:a"])
    rerender(wrapPage(null))
    expect(mocks.timelineArgs.at(-1)?.[6]).toBeUndefined()
  })
})

describe("the Tasks source", () => {
  it("narrows the timeline query to task events", async () => {
    vi.spyOn(api, "watchers").mockResolvedValue({ watchers: [], polling: false })
    const user = userEvent.setup()
    wrap("details")
    const sourcesOf = (call: unknown[]) => call[1]
    expect(sourcesOf(mocks.timelineArgs.at(-1)!)).toEqual([])
    await user.click(await screen.findByRole("button", { name: /tasks/i }))
    // "task" is the resource_types value the server filters task events on.
    expect(sourcesOf(mocks.timelineArgs.at(-1)!)).toEqual(["task"])
  })
})

// Compile-time only (vitest does not type-check; `tsc` does): `filters` without
// `resourceKeys` must not type-check, or a page could pass one and forget the
// other and render a permanent spinner. If `resourceKeys` becomes optional
// again, the directive below is unused and tsc fails with TS2578.
export function filtersWithoutResourceKeysIsATypeError(filters: PageFilters) {
  // @ts-expect-error resourceKeys is required alongside filters
  const page: Parameters<typeof useActivityPanel>[0]["page"] = { filters }
  return page
}
