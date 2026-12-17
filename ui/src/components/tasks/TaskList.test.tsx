import { useState } from "react"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MantineProvider } from "@mantine/core"
import { Notifications, notifications } from "@mantine/notifications"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { api } from "../../api/client"
import type { Task } from "../../api/types"
import { SearchContext } from "../search/SearchContext"
import { TASK_LIST_KEY } from "../../lib/taskListPrefs"
import { buildSections } from "../../lib/taskSections"
import { useTaskListPrefs } from "../../hooks/useTaskListPrefs"
import { TaskList } from "./TaskList"
import { TaskModalProvider, useTaskModal } from "./modal/TaskModalProvider"
import { TaskListToolbar } from "./TaskListToolbar"
import { dropHint, dropIndicatorFor, dropPlanFor, taskDraggableId } from "./taskDrag"

vi.mock("../../api/client", async (orig) => ({
  ...(await orig<typeof import("../../api/client")>()),
  api: {
    tasks: vi.fn(),
    createTask: vi.fn(),
    updateTask: vi.fn(),
    setTaskState: vi.fn(),
    moveTask: vi.fn(),
    undoTask: vi.fn(),
  },
}))

const task = (id: number, extra: Partial<Task> = {}): Task => ({
  id, ref: `T${id}`, title: `task ${id}`, description: "", state: "not_started", priority: "none", starred: false,
  rank: `r${id}`, created_at: "", updated_at: "", archived: false, links: [], implicit_worktrees: [],
  subtasks_total: 0, subtasks_done: 0, blocked: false, blocker_count: 0, open_blockers: [], ...extra,
})

/** Shows which task the modal has open. */
function OpenProbe() {
  const { openId } = useTaskModal()
  return <span data-testid="open-id">{openId ?? "none"}</span>
}
const openId = () => screen.getByTestId("open-id").textContent

function wrap(ui: React.ReactNode, terms: string[] = []) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  lastQc = qc
  return render(
    <MantineProvider>
      <Notifications />
      <QueryClientProvider client={qc}>
        <TaskModalProvider>
          <SearchContext.Provider value={{ terms }}>{ui}</SearchContext.Provider>
          <OpenProbe />
        </TaskModalProvider>
      </QueryClientProvider>
    </MantineProvider>,
  )
}

/** The QueryClient of the latest wrap, for tests that stand in for SSE. */
let lastQc!: QueryClient

const setPrefs = (p: object) => window.localStorage.setItem(TASK_LIST_KEY, JSON.stringify(p))

beforeEach(() => {
  vi.mocked(api.tasks).mockResolvedValue([task(1, { title: "alpha one" }), task(2, { title: "beta two" })])
  vi.mocked(api.createTask).mockResolvedValue(task(9))
})
afterEach(() => {
  cleanup()
  notifications.clean()
  vi.clearAllMocks()
  window.localStorage.clear()
  // The modal lives in ?task=; jsdom's URL outlives a test.
  window.history.replaceState({}, "", "/")
})

describe("TaskList undo", () => {
  it("a row's state change offers an undo, which takes back its event", async () => {
    vi.mocked(api.setTaskState).mockResolvedValue(task(1, { state: "in_progress", undo_event_id: 41 }))
    vi.mocked(api.undoTask).mockResolvedValue(undefined)
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await user.click(await screen.findByRole("button", { name: "State of “alpha one”: Not started" }))
    await user.click(await screen.findByRole("menuitem", { name: "In progress" }))
    expect(await screen.findByText("Marked “alpha one” in progress")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Undo" }))
    expect(api.undoTask).toHaveBeenCalledWith(41)
  })

  it("offers no undo when the change changed nothing", async () => {
    vi.mocked(api.setTaskState).mockResolvedValue(task(1))
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await user.click(await screen.findByRole("button", { name: "State of “alpha one”: Not started" }))
    await user.click(await screen.findByRole("menuitem", { name: "Not started" }))
    await waitFor(() => expect(api.setTaskState).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument()
  })
})

describe("TaskList opens the modal", () => {
  it("a row click opens its task", async () => {
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await user.click(await screen.findByRole("button", { name: "beta two" }))
    expect(openId()).toBe("2")
    expect(new URLSearchParams(window.location.search).get("task")).toBe("2")
  })

  it("picking a state from a row's portalled menu changes state without opening", async () => {
    vi.mocked(api.setTaskState).mockResolvedValue(task(1, { state: "done" }))
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await user.click(await screen.findByRole("button", { name: "State of “alpha one”: Not started" }))
    await user.click(await screen.findByRole("menuitem", { name: "Done" }))
    await waitFor(() => expect(api.setTaskState).toHaveBeenCalled())
    expect(openId()).toBe("none")
  })

  it("Add & open creates the task and opens the new id; Enter only adds", async () => {
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    const input = screen.getByRole("textbox", { name: "New task" })
    await user.type(input, "stay{Enter}")
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(input).toHaveValue(""))
    expect(openId()).toBe("none")
    await user.type(input, "go")
    await user.click(screen.getByRole("button", { name: "Add & open" }))
    await waitFor(() => expect(openId()).toBe("9"))
    expect(api.createTask).toHaveBeenCalledTimes(2)
    expect(api.createTask).toHaveBeenLastCalledWith({ title: "go", priority: "none", starred: false, state: "not_started", after: 2 })
  })
})

describe("TaskList quick add", () => {
  it("quick add reveals star, status and priority on focus and adds after the last visible task", async () => {
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "worktree", path: "/w" }} />)
    await screen.findByText("beta two")
    const input = screen.getByRole("textbox", { name: "New task" })
    expect(screen.queryByRole("button", { name: "Star new task" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull()

    await user.click(input)
    expect(screen.getByRole("button", { name: "Star new task" })).toBeInTheDocument()
    expect(screen.getByRole("textbox", { name: "New task status" })).toBeInTheDocument()
    expect(screen.getByRole("textbox", { name: "New task priority" })).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Star new task" }))
    await user.type(input, "gamma")
    await user.click(screen.getByRole("button", { name: "Add" }))
    await waitFor(() => expect(api.createTask).toHaveBeenCalled())
    expect(api.createTask).toHaveBeenCalledWith({
      title: "gamma", priority: "none", starred: true, state: "not_started", after: 2, path: "/w",
    })
  })

  it("omits after when nothing is visible", async () => {
    vi.mocked(api.tasks).mockResolvedValue([])
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    const input = screen.getByRole("textbox", { name: "New task" })
    await waitFor(() => expect(api.tasks).toHaveBeenCalled())
    await user.type(input, "first{Enter}")
    await waitFor(() => expect(api.createTask).toHaveBeenCalled())
    expect(api.createTask).toHaveBeenCalledWith({ title: "first", priority: "none", starred: false, state: "not_started" })
  })

  it("in a non-draggable sort, adds after the open task last in MASTER order, not display order", async () => {
    setPrefs({ sort: "due" })
    // Due order shows 2 (due) before 1 (no due); master order is 1, 2, so the
    // display's last row (1) is the wrong anchor.
    vi.mocked(api.tasks).mockResolvedValue([
      task(1, { title: "alpha one" }), task(2, { title: "beta two", due: "2026-01-01" }),
      task(3, { title: "done", state: "done", rank: "r9" }),
    ])
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    await user.type(screen.getByRole("textbox", { name: "New task" }), "next{Enter}")
    await waitFor(() => expect(api.createTask).toHaveBeenCalled())
    expect(api.createTask).toHaveBeenCalledWith({ title: "next", priority: "none", starred: false, state: "not_started", after: 2 })
  })

  it("Enter keeps focus for the next task", async () => {
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    const input = screen.getByRole("textbox", { name: "New task" })
    await user.type(input, "next{Enter}")
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(input).toHaveValue(""))
    expect(input).toHaveFocus()
    expect(input).not.toBeDisabled()
  })
})

describe("TaskList priority menu", () => {
  it("picking a priority updates the task with it", async () => {
    vi.mocked(api.updateTask).mockResolvedValue(task(1, { priority: "high" }))
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await user.click(await screen.findByRole("button", { name: "Priority of “alpha one”: None" }))
    await user.click(await screen.findByRole("menuitem", { name: /High/ }))
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledWith(1, { priority: "high" }))
    expect(openId()).toBe("none")
  })
})

function ToolbarHarness({ onAddTask }: { onAddTask?: () => void } = {}) {
  const [prefs, set] = useTaskListPrefs()
  return <TaskListToolbar prefs={prefs} onChange={set} onAddTask={onAddTask} />
}

describe("TaskListToolbar", () => {
  afterAll(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })

  it("has no Add task button without onAddTask, and calls it when there is one", async () => {
    const user = userEvent.setup()
    const { unmount } = wrap(<ToolbarHarness />)
    expect(screen.queryByRole("button", { name: "Add task" })).toBeNull()
    unmount()
    const onAddTask = vi.fn()
    wrap(<ToolbarHarness onAddTask={onAddTask} />)
    const add = screen.getByRole("button", { name: "Add task" })
    // It leads the toolbar: before Sort.
    expect(add.compareDocumentPosition(screen.getByRole("textbox", { name: "Sort tasks" })))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    await user.click(add)
    expect(onAddTask).toHaveBeenCalledTimes(1)
  })

  it("keeps the view options in a dropdown, Include archived disabled until Show completed", async () => {
    const user = userEvent.setup()
    wrap(<ToolbarHarness />)
    await user.click(screen.getByRole("button", { name: "View options" }))
    expect(await screen.findByRole("switch", { name: "Include archived" })).toBeDisabled()
    await user.click(screen.getByRole("switch", { name: "Show completed" }))
    expect(screen.getByRole("switch", { name: "Include archived" })).toBeEnabled()
    expect(JSON.parse(window.localStorage.getItem(TASK_LIST_KEY)!).showCompleted).toBe(true)
  })

  it("pins in-progress and starred tasks by default, and each toggle saves", async () => {
    const user = userEvent.setup()
    wrap(<ToolbarHarness />)
    await user.click(screen.getByRole("button", { name: "View options" }))
    const inProgress = await screen.findByRole("switch", { name: "Pin in-progress tasks to top" })
    const starred = screen.getByRole("switch", { name: "Pin starred tasks to top" })
    expect(inProgress).toBeChecked()
    expect(starred).toBeChecked()
    await user.click(inProgress)
    await user.click(starred)
    expect(JSON.parse(window.localStorage.getItem(TASK_LIST_KEY)!)).toMatchObject({ pinInProgress: false, pinStarred: false })
  })

  it("offers Priority first, State after it and Custom last", async () => {
    // The open dropdown scrolls its selected option into view; jsdom lacks it.
    Element.prototype.scrollIntoView = () => {}
    const user = userEvent.setup()
    wrap(<ToolbarHarness />)
    await user.click(screen.getByRole("textbox", { name: "Sort tasks" }))
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent)
    expect(options).toEqual(["Priority", "State", "Due date", "Updated", "Custom"])
    await user.click(screen.getByRole("option", { name: "State" }))
    expect(JSON.parse(window.localStorage.getItem(TASK_LIST_KEY)!).sort).toBe("state")
  })

  it("has no pin", () => {
    wrap(<ToolbarHarness />)
    expect(screen.queryByRole("button", { name: /pin task list/i })).toBeNull()
  })
})

/**
 * jsdom has no layout: every element's scrollHeight and clientHeight are 0.
 * Mock both on the prototype so the list body reads as overflowing (or not).
 */
function mockOverflow(scrollHeight: number, clientHeight: number) {
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => scrollHeight })
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => clientHeight })
}
function unmockOverflow() {
  // Deleting the own properties restores Element.prototype's getters.
  delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
  delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
}

describe("TaskList expand footer", () => {
  const twelve = () => Array.from({ length: 12 }, (_, i) => task(i + 1))
  afterEach(unmockOverflow)

  it("offers Show all (N) when the capped list overflows, and calls onToggle", async () => {
    mockOverflow(500, 240)
    vi.mocked(api.tasks).mockResolvedValue(twelve())
    const onToggle = vi.fn()
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} maxRows={8} expand={{ expanded: false, onToggle }} />)
    await screen.findByText("task 12")
    const btn = await screen.findByRole("button", { name: "Show all (12)" })
    await user.click(btn)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it("offers nothing when the list fits", async () => {
    mockOverflow(240, 240)
    vi.mocked(api.tasks).mockResolvedValue(twelve())
    wrap(<TaskList scope={{ kind: "all" }} maxRows={8} expand={{ expanded: false, onToggle: vi.fn() }} />)
    await screen.findByText("task 12")
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull()
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull()
  })

  it("expanded from an overflowing list: Show less, and no cap", async () => {
    mockOverflow(500, 240)
    vi.mocked(api.tasks).mockResolvedValue(twelve())
    function Harness() {
      const [expanded, setExpanded] = useState(false)
      return <TaskList scope={{ kind: "all" }} maxRows={8} expand={{ expanded, onToggle: () => setExpanded((e) => !e) }} />
    }
    const user = userEvent.setup()
    wrap(<Harness />)
    await user.click(await screen.findByRole("button", { name: "Show all (12)" }))
    expect(screen.getByTestId("task-list-body").style.maxHeight).toBe("")
    expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument()
  })

  it("expanded while it fits (only widened): no Show less", async () => {
    vi.mocked(api.tasks).mockResolvedValue(twelve().slice(0, 2))
    wrap(<TaskList scope={{ kind: "all" }} maxRows={8} expand={{ expanded: true, onToggle: () => {} }} />)
    await screen.findByText("task 2")
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull()
  })

  it("Show less keeps the same button, and its focus", async () => {
    mockOverflow(500, 240)
    vi.mocked(api.tasks).mockResolvedValue(twelve())
    function Harness() {
      const [expanded, setExpanded] = useState(false)
      return <TaskList scope={{ kind: "all" }} maxRows={8} expand={{ expanded, onToggle: () => setExpanded((e) => !e) }} />
    }
    const user = userEvent.setup()
    wrap(<Harness />)
    const btn = await screen.findByRole("button", { name: "Show all (12)" })
    await user.click(btn)
    expect(btn).toHaveTextContent("Show less")
    await user.click(btn)
    expect(btn.isConnected).toBe(true)
    expect(btn).toHaveTextContent("Show all (12)")
    expect(document.activeElement).toBe(btn)
  })

  it("watches the content under the cap, not only the capped box", async () => {
    // Each observation with the callback that would hear about it.
    const observed: { el: Element; cb: (entries: ResizeObserverEntry[]) => void }[] = []
    const Orig = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      cb: (entries: ResizeObserverEntry[]) => void
      constructor(cb: (entries: ResizeObserverEntry[]) => void) { this.cb = cb }
      observe(el: Element) { observed.push({ el, cb: this.cb }) }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    try {
      let tall = false
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => (tall ? 300 : 210) })
      Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 240 })
      vi.mocked(api.tasks).mockResolvedValue(Array.from({ length: 7 }, (_, i) => task(i + 1)))
      wrap(<TaskList scope={{ kind: "all" }} maxRows={8} expand={{ expanded: false, onToggle: vi.fn() }} />)
      await screen.findByText("task 7")
      const body = screen.getByTestId("task-list-body")
      const inner = observed.find(({ el }) => el !== body && body.contains(el))
      expect(inner).toBeDefined()
      // Only the content grew: tell just its observer.
      tall = true
      act(() => inner!.cb([]))
      expect(await screen.findByRole("button", { name: "Show all (7)" })).toBeInTheDocument()
    } finally {
      globalThis.ResizeObserver = Orig
    }
  })

  it("without expand, neither button renders", async () => {
    mockOverflow(500, 240)
    vi.mocked(api.tasks).mockResolvedValue(twelve())
    wrap(<TaskList scope={{ kind: "all" }} maxRows={8} />)
    await screen.findByText("task 12")
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull()
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull()
  })
})

describe("TaskList", () => {
  it("heads each group, with its count, once a pinned group shows", async () => {
    const headers = () => Array.from(document.querySelectorAll<HTMLElement>("[data-task-group-header]"))
      .map((h) => h.textContent)
    setPrefs({ sort: "custom", pinInProgress: true, showCompleted: true })
    vi.mocked(api.tasks).mockResolvedValue([
      task(1, { title: "working one", state: "in_progress" }),
      task(2, { title: "starred two", starred: true }),
      task(3, { title: "plain three" }),
      task(4, { title: "plain four" }),
      task(5, { title: "done five", state: "done", completed_at: "2026-10-02T00:00:00Z" }),
    ])
    const first = wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("plain three")
    expect(headers()).toEqual(["In progress · 1", "Starred · 1", "Other tasks · 2", "Completed · 1"])
    first.unmount()

    // Priority sort splits Starred by priority: still one header, counting both.
    setPrefs({ sort: "priority", pinInProgress: false })
    vi.mocked(api.tasks).mockResolvedValue([
      task(1, { title: "starred high", starred: true, priority: "high" }),
      task(2, { title: "starred low", starred: true, priority: "low" }),
      task(3, { title: "plain high", priority: "high" }),
      task(4, { title: "plain low", priority: "low" }),
    ])
    const second = wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("plain high")
    expect(headers()).toEqual(["Starred · 2", "Other tasks · 2"])
    second.unmount()

    // No pinned group showing: one plain list, no headers.
    vi.mocked(api.tasks).mockResolvedValue([task(1, { title: "plain one" }), task(2, { title: "plain two" })])
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("plain two")
    expect(headers()).toEqual([])
  })

  it("disables drag outside custom/priority/state with a hint", async () => {
    setPrefs({ sort: "due" })
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    const grip = screen.getByRole("button", { name: "Drag to reorder alpha one" })
    expect(grip).toHaveAttribute("data-disabled")
    await user.hover(grip)
    expect(await screen.findByText("Drag to reorder works in Custom, Priority or State order")).toBeInTheDocument()
  })

  it("enables drag in state order", async () => {
    setPrefs({ sort: "state" })
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    expect(screen.getByRole("button", { name: "Drag to reorder alpha one" })).not.toHaveAttribute("data-disabled")
  })

  it("enables drag in custom order", async () => {
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    expect(screen.getByRole("button", { name: "Drag to reorder alpha one" })).not.toHaveAttribute("data-disabled")
  })

  it("search terms narrow the list", async () => {
    wrap(<TaskList scope={{ kind: "all" }} />, ["alpha"])
    await screen.findByText("alpha one")
    expect(screen.queryByText("beta two")).toBeNull()
  })

  it("an empty section renders nothing: no strip, no label", async () => {
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    expect(screen.queryByText(/Drag here/)).toBeNull()
    expect(document.querySelector("[data-task-strip]")).toBeNull()
    expect(document.querySelector("[data-task-section=starred]")).toBeNull()
    expect(screen.queryByText("Starred")).toBeNull()
    expect(screen.queryByText("Tasks")).toBeNull()
  })

  it("Priority sort labels no group and hides the empty ones", async () => {
    setPrefs({ sort: "priority" })
    vi.mocked(api.tasks).mockResolvedValue([task(1), task(2, { priority: "medium" })])
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("task 2")
    expect(document.querySelector('[data-task-section="medium"]')).not.toBeNull()
    expect(document.querySelector('[data-task-section="none"]')).not.toBeNull()
    expect(document.querySelector('[data-task-section="high"]')).toBeNull()
    expect(document.querySelector('[data-task-section="low"]')).toBeNull()
    expect(document.querySelector("[data-task-section-label]")).toBeNull()
    expect(screen.queryByText("No priority")).toBeNull()
    expect(screen.queryByText(/Drag here/)).toBeNull()
    expect(document.querySelector("[data-task-strip]")).toBeNull()
  })

  it("heads the groups in every sort: Starred on top, Completed last", async () => {
    for (const sort of ["custom", "priority", "due"]) {
      setPrefs({ sort, showCompleted: true })
      vi.mocked(api.tasks).mockResolvedValue([
        task(2, { priority: "medium" }), task(3, { state: "done", completed_at: "x" }), task(1, { starred: true }),
      ])
      wrap(<TaskList scope={{ kind: "all" }} />)
      await screen.findByText("task 3")
      expect(Array.from(document.querySelectorAll<HTMLElement>("[data-task-group-header]")).map((h) => h.dataset.taskGroupHeader))
        .toEqual(["starred", "rest", "completed"])
      const order = Array.from(document.querySelectorAll<HTMLElement>("[data-task-sortable]")).map((e) => e.dataset.taskSortable)
      expect(order).toEqual(["1", "2", "3"])
      cleanup()
    }
  })

  it("an empty list says so", async () => {
    vi.mocked(api.tasks).mockResolvedValue([])
    wrap(<TaskList scope={{ kind: "all" }} />)
    expect(await screen.findByText("No tasks.")).toBeInTheDocument()
    expect(screen.queryByText(/Drag here/)).toBeNull()
  })

  it.each([
    ["custom, one section", { sort: "custom" }, [task(1), task(2)]],
    ["custom, two sections", { sort: "custom" }, [task(1, { starred: true }), task(2)]],
    ["priority", { sort: "priority" }, [task(1, { starred: true }), task(2, { priority: "high" }), task(3)]],
    ["due", { sort: "due" }, [task(1, { starred: true }), task(2)]],
  ])("rows are never indented: %s", async (_name, prefs, tasks) => {
    setPrefs(prefs)
    vi.mocked(api.tasks).mockResolvedValue(tasks)
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("task 2")
    const rows = document.querySelectorAll<HTMLElement>("[data-task-row]")
    expect(rows.length).toBe(tasks.length)
    rows.forEach((r) => expect(parseFloat(r.style.paddingLeft)).toBe(0))
  })

  it("caps its height at maxRows, and at a quarter of the viewport", async () => {
    wrap(<TaskList scope={{ kind: "all" }} maxRows={8} />)
    await screen.findByText("beta two")
    const body = screen.getByTestId("task-list-body")
    expect(body.style.maxHeight).toBe("min(240px, 25dvh)")
    expect(body).toHaveStyle({ overflowY: "auto" })
  })

  it("capped, the scroll box bleeds into the panel's left padding so a marked row's bar is not clipped", async () => {
    wrap(<TaskList scope={{ kind: "all" }} maxRows={8} />)
    await screen.findByText("beta two")
    const body = screen.getByTestId("task-list-body")
    expect(body.style.marginLeft).toBe("calc(-1 * var(--mantine-spacing-xs))")
    expect(body.style.paddingLeft).toBe("var(--mantine-spacing-xs)")
  })
})

/*
 * End-to-end drags through dnd-kit's KeyboardSensor: focus a grip, Space to
 * pick up, an arrow to move, Space to drop. jsdom has no layout, so rows
 * are laid out 30px apart in document order. The overlay measures as the
 * row it lifts.
 */
describe("TaskList keyboard drag", () => {
  const ROW = 30
  const rect = (top: number, height: number) =>
    ({ x: 0, y: top, top, left: 0, width: 300, height, right: 300, bottom: top + height, toJSON: () => ({}) }) as DOMRect
  const leaves = () => Array.from(document.querySelectorAll<HTMLElement>("[data-task-sortable]"))
  let lifted: HTMLElement | null = null

  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const all = leaves()
      const leafRect = (el: Element) => rect(all.indexOf(el as HTMLElement) * ROW, ROW)
      if (this.matches("[data-task-sortable]")) return leafRect(this)
      // dnd-kit measures the overlay by its content.
      if (lifted && this.matches("[data-testid=task-drag-overlay]")) return leafRect(lifted)
      return rect(0, 0)
    })
  })
  afterEach(() => {
    lifted = null
    vi.mocked(Element.prototype.getBoundingClientRect).mockRestore()
  })

  async function drag(title: string, key: "ArrowDown" | "ArrowUp") {
    const grip = screen.getByRole("button", { name: `Drag to reorder ${title}` })
    lifted = grip.closest<HTMLElement>("[data-task-sortable]")
    const before = leaves().length
    act(() => grip.focus())
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    // Picking up a row adds no labels: nothing moves under it.
    expect(leaves()).toHaveLength(before)
    expect(await screen.findByTestId("task-drag-overlay")).toHaveTextContent(title)
    fireEvent.keyDown(grip, { code: key, key })
    fireEvent.keyDown(grip, { code: "Space", key: " " })
  }

  it("a grip press without a drag, a keyboard drag, and the click after a mouse drag do not open the modal", async () => {
    vi.mocked(api.moveTask).mockResolvedValue(undefined as never)
    const user = userEvent.setup()
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    // A plain click on the grip.
    await user.click(screen.getByRole("button", { name: "Drag to reorder alpha one" }))
    expect(openId()).toBe("none")

    // A keyboard drag: Space/Enter on the grip are the sensor's, not the row's.
    await drag("alpha one", "ArrowDown")
    await waitFor(() => expect(api.moveTask).toHaveBeenCalledTimes(1))
    expect(openId()).toBe("none")

    // A mouse drag past the 4px threshold, then the click the browser fires
    // on release, landing on the row: dnd-kit swallows it at the document.
    const grip = screen.getByRole("button", { name: "Drag to reorder beta two" })
    lifted = grip.closest<HTMLElement>("[data-task-sortable]")
    fireEvent.mouseDown(grip, { button: 0, clientX: 5, clientY: 5 })
    fireEvent.mouseMove(document, { clientX: 5, clientY: 20 })
    expect(await screen.findByTestId("task-drag-overlay")).toHaveTextContent("beta two")
    fireEvent.mouseUp(document, { clientX: 5, clientY: 20 })
    const row = lifted!.querySelector<HTMLElement>("[data-task-row]")!
    fireEvent.click(row)
    expect(openId()).toBe("none")
    // The control: once dnd-kit's 50ms suppression lapses, the same click opens.
    await act(() => new Promise((r) => setTimeout(r, 80)))
    fireEvent.click(row)
    expect(openId()).toBe("2")
  })

  it("a mouse drag starts anywhere on the row, the title included, but not on its controls", async () => {
    wrap(<TaskList scope={{ kind: "all" }} />)
    const title = await screen.findByText("beta two")
    lifted = title.closest<HTMLElement>("[data-task-sortable]")
    // From the checkbox: no drag.
    const checkbox = screen.getByRole("button", { name: /^State of “beta two”/ })
    fireEvent.mouseDown(checkbox, { button: 0, clientX: 5, clientY: 5 })
    fireEvent.mouseMove(document, { clientX: 5, clientY: 20 })
    fireEvent.mouseUp(document, { clientX: 5, clientY: 20 })
    expect(screen.queryByTestId("task-drag-overlay")).toBeNull()
    // A touch on the title: no drag either, so a swipe still scrolls.
    fireEvent.touchStart(title, { touches: [{ clientX: 5, clientY: 5 }] })
    fireEvent.touchMove(document, { touches: [{ clientX: 5, clientY: 20 }] })
    fireEvent.touchEnd(document, { changedTouches: [{ clientX: 5, clientY: 20 }] })
    expect(screen.queryByTestId("task-drag-overlay")).toBeNull()
    // The mouse from the title: a drag.
    fireEvent.mouseDown(title, { button: 0, clientX: 5, clientY: 5 })
    fireEvent.mouseMove(document, { clientX: 5, clientY: 20 })
    expect(await screen.findByTestId("task-drag-overlay")).toHaveTextContent("beta two")
    fireEvent.mouseUp(document, { clientX: 5, clientY: 20 })
  })

  const order = () => leaves().map((el) => Number(el.dataset.taskSortable))
  /** A promise and the handles to settle it, for an API call held in flight. */
  function deferred<T>() {
    let resolve!: (v: T) => void
    let reject!: (e: Error) => void
    const promise = new Promise<T>((rs, rj) => { resolve = rs; reject = rj })
    return { promise, resolve, reject }
  }

  it("a drop shows the new order at once, and holds it through a refetch until the save lands", async () => {
    vi.mocked(api.tasks).mockResolvedValue([task(1, { title: "alpha one" }), task(2, { title: "beta two" }), task(3, { title: "gamma" })])
    const save = deferred<undefined>()
    vi.mocked(api.moveTask).mockReturnValue(save.promise as never)
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("gamma")
    await drag("alpha one", "ArrowDown")
    // No snap back to the old order while the save is in flight.
    expect(order()).toEqual([2, 1, 3])
    await waitFor(() => expect(api.moveTask).toHaveBeenCalledWith(1, { after: 2 }))

    // An SSE refetch mid-save still answers the old order: it must not show.
    await act(() => lastQc.invalidateQueries({ queryKey: ["tasks"] }))
    expect(order()).toEqual([2, 1, 3])

    // The save lands and the server agrees.
    vi.mocked(api.tasks).mockResolvedValue([
      task(2, { title: "beta two" }), task(1, { title: "alpha one", rank: "r2m" }), task(3, { title: "gamma" }),
    ])
    await act(async () => { save.resolve(undefined) })
    await waitFor(() => expect(order()).toEqual([2, 1, 3]))

    // From then on the server's order is what shows: nothing optimistic lingers.
    vi.mocked(api.tasks).mockResolvedValue([
      task(3, { title: "gamma", rank: "r0" }), task(2, { title: "beta two" }), task(1, { title: "alpha one", rank: "r2m" }),
    ])
    await act(() => lastQc.invalidateQueries({ queryKey: ["tasks"] }))
    await waitFor(() => expect(order()).toEqual([3, 2, 1]))
  })

  it("a failed drop puts the old order back and says why", async () => {
    const save = deferred<undefined>()
    vi.mocked(api.moveTask).mockReturnValue(save.promise as never)
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    await drag("alpha one", "ArrowDown")
    expect(order()).toEqual([2, 1])
    await act(async () => { save.reject(new Error("boom")) })
    await waitFor(() => expect(order()).toEqual([1, 2]))
    expect(screen.getByText("boom")).toBeInTheDocument()
  })

  it("while dragging, the source slot is an empty placeholder and the copy is opaque", async () => {
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    const grip = screen.getByRole("button", { name: "Drag to reorder alpha one" })
    lifted = grip.closest<HTMLElement>("[data-task-sortable]")
    act(() => grip.focus())
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    const overlay = await screen.findByTestId("task-drag-overlay")
    expect(overlay).toHaveClass("task-drag-overlay")
    // Not the panel's translucent wash: the rows beneath must not show through.
    expect(overlay).not.toHaveClass("task-panel")
    expect(lifted).toHaveAttribute("data-dragging")
    expect(lifted).toHaveClass("task-drag-placeholder")
    fireEvent.keyDown(grip, { code: "Escape", key: "Escape" })
    await waitFor(() => expect(lifted).not.toHaveAttribute("data-dragging"))
  })

  it("a drag into another section marks where it will land, before the row it is over", async () => {
    setPrefs({ sort: "custom" })
    vi.mocked(api.tasks).mockResolvedValue([
      task(4, { title: "star four", starred: true }), task(1, { title: "alpha one" }), task(2, { title: "beta two" }),
    ])
    vi.mocked(api.moveTask).mockResolvedValue(undefined as never)
    vi.mocked(api.updateTask).mockResolvedValue(undefined as never)
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("star four")
    const grip = screen.getByRole("button", { name: "Drag to reorder star four" })
    lifted = grip.closest<HTMLElement>("[data-task-sortable]")
    act(() => grip.focus())
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    await screen.findByTestId("task-drag-overlay")
    expect(document.querySelector("[data-task-drop-line]")).toBeNull()
    fireEvent.keyDown(grip, { code: "ArrowDown", key: "ArrowDown" })

    const alpha = document.querySelector<HTMLElement>('[data-task-sortable="1"]')!
    await waitFor(() => expect(alpha.querySelector("[data-task-drop-line]")).toHaveAttribute("data-task-drop-line", "before"))
    expect(document.querySelectorAll("[data-task-drop-line]")).toHaveLength(1)
    expect(document.querySelector('[data-task-section="rest"]')).toHaveAttribute("data-drop-target")
    expect(document.querySelectorAll("[data-task-band]")).toHaveLength(2)
    // The hint rides on the dragged copy, not the section; the bands keep their tags.
    expect(screen.getByTestId("task-drag-overlay").querySelector("[data-task-drop-hint]")).toHaveTextContent("Unstar")
    expect(document.querySelectorAll("[data-task-drop-hint]")).toHaveLength(1)
    expect(document.querySelectorAll("[data-task-band-tag]")).toHaveLength(2)
    expect(document.querySelector('[data-task-section="starred"]')).not.toHaveAttribute("data-drop-target")

    // And the drop lands exactly there.
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    await waitFor(() => expect(api.moveTask).toHaveBeenCalledWith(4, { before: 1 }))
    expect(api.updateTask).toHaveBeenCalledWith(4, { starred: false })
    expect(document.querySelector("[data-task-drop-line]")).toBeNull()
    expect(document.querySelector("[data-drop-target]")).toBeNull()
    expect(document.querySelector("[data-task-band]")).toBeNull()
  })

  it("a drag within a section marks no line: its open slot already shows where it lands", async () => {
    vi.mocked(api.tasks).mockResolvedValue([task(1, { title: "alpha one" }), task(2, { title: "beta two" }), task(3, { title: "gamma" })])
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("gamma")
    const grip = screen.getByRole("button", { name: "Drag to reorder alpha one" })
    lifted = grip.closest<HTMLElement>("[data-task-sortable]")
    act(() => grip.focus())
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    await screen.findByTestId("task-drag-overlay")
    fireEvent.keyDown(grip, { code: "ArrowDown", key: "ArrowDown" })
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(document.querySelector("[data-task-drop-line]")).toBeNull()
    expect(document.querySelector("[data-drop-target]")).toBeNull()
    expect(document.querySelector("[data-task-drop-hint]")).toBeNull()
    fireEvent.keyDown(grip, { code: "Escape", key: "Escape" })
  })

  it("Priority sort: while dragging, each shown section is a band, with no layout change", async () => {
    setPrefs({ sort: "priority" })
    vi.mocked(api.tasks).mockResolvedValue([
      task(1, { title: "alpha one", priority: "high" }),
      task(2, { title: "beta two", priority: "high" }),
      task(3, { title: "gamma", priority: "medium" }),
      task(4, { title: "star four", starred: true }),
    ])
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("gamma")
    expect(document.querySelector("[data-task-band]")).toBeNull()
    expect(document.querySelector("[data-task-band-tag]")).toBeNull()
    const grip = screen.getByRole("button", { name: "Drag to reorder alpha one" })
    lifted = grip.closest<HTMLElement>("[data-task-sortable]")
    const before = leaves().length
    act(() => grip.focus())
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    await screen.findByTestId("task-drag-overlay")
    expect(leaves()).toHaveLength(before)
    const bands = Array.from(document.querySelectorAll<HTMLElement>("[data-task-band]")).map((b) => b.dataset.taskSection)
    // Every shown section; empty groups stay hidden.
    expect(bands).toEqual(["starred:none", "high", "medium"])
    // Each band's tag names it, out of the flow.
    const tags = Array.from(document.querySelectorAll<HTMLElement>("[data-task-band-tag]"))
    expect(tags.map((t) => t.textContent)).toEqual(["★ No priority", "!!! High", "!! Medium"])
    tags.forEach((t) => expect(t.style.position).toBe("absolute"))
    // No set-priority hint over its own group.
    expect(document.querySelector("[data-task-drop-hint]")).toBeNull()
    fireEvent.keyDown(grip, { code: "Escape", key: "Escape" })
    await waitFor(() => expect(document.querySelector("[data-task-band]")).toBeNull())
  })

  it("Priority sort: over another group, a hint says the drop sets its priority; within its own, none", async () => {
    setPrefs({ sort: "priority" })
    vi.mocked(api.tasks).mockResolvedValue([
      task(1, { title: "alpha one", priority: "high" }),
      task(2, { title: "beta two", priority: "high" }),
      task(3, { title: "gamma" }),
    ])
    vi.mocked(api.moveTask).mockResolvedValue(undefined as never)
    vi.mocked(api.updateTask).mockResolvedValue(undefined as never)
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("gamma")
    const grip = screen.getByRole("button", { name: "Drag to reorder alpha one" })
    lifted = grip.closest<HTMLElement>("[data-task-sortable]")
    act(() => grip.focus())
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    await screen.findByTestId("task-drag-overlay")
    // Down onto beta two: its own group.
    fireEvent.keyDown(grip, { code: "ArrowDown", key: "ArrowDown" })
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(document.querySelector("[data-task-drop-hint]")).toBeNull()
    // Down again onto gamma: No priority.
    fireEvent.keyDown(grip, { code: "ArrowDown", key: "ArrowDown" })
    const overlay = screen.getByTestId("task-drag-overlay")
    await waitFor(() => expect(overlay.querySelector("[data-task-drop-hint]")).toHaveTextContent("Remove priority"))
    expect(document.querySelectorAll("[data-task-drop-hint]")).toHaveLength(1)
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledWith(1, { priority: "none" }))
    expect(document.querySelector("[data-task-drop-hint]")).toBeNull()
  })

  it("Priority sort: starred splits by priority, and a drag up into a starred group stars it and sets its priority", async () => {
    setPrefs({ sort: "priority" })
    vi.mocked(api.tasks).mockResolvedValue([
      task(1, { title: "star high", starred: true, priority: "high" }),
      task(2, { title: "star medium", starred: true, priority: "medium" }),
      task(3, { title: "beta two" }),
    ])
    const save = deferred<undefined>()
    vi.mocked(api.moveTask).mockReturnValue(save.promise as never)
    vi.mocked(api.updateTask).mockResolvedValue(undefined as never)
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    const shownSections = () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-task-section]")).map((s) => s.dataset.taskSection)
    // Empty starred groups render nothing.
    expect(shownSections()).toEqual(["starred:high", "starred:medium", "none"])

    const grip = screen.getByRole("button", { name: "Drag to reorder beta two" })
    lifted = grip.closest<HTMLElement>("[data-task-sortable]")
    act(() => grip.focus())
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    const overlay = await screen.findByTestId("task-drag-overlay")
    const tags = Array.from(document.querySelectorAll<HTMLElement>("[data-task-band-tag]")).map((t) => t.textContent)
    expect(tags).toEqual(["★ High", "★ Medium", "No priority"])
    // Up onto star medium.
    fireEvent.keyDown(grip, { code: "ArrowUp", key: "ArrowUp" })
    await waitFor(() => expect(overlay.querySelector("[data-task-drop-hint]")).toHaveTextContent("Star · Set priority: Medium"))
    // On the copy, out of the flow; not on any band, whose tags stay.
    expect(overlay.querySelector<HTMLElement>("[data-task-drop-hint]")!.style.position).toBe("absolute")
    expect(document.querySelectorAll("[data-task-drop-hint]")).toHaveLength(1)
    expect(document.querySelectorAll("[data-task-band-tag]")).toHaveLength(3)

    fireEvent.keyDown(grip, { code: "Space", key: " " })
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledWith(3, { starred: true, priority: "medium" }))
    // Already in its new group while the save is in flight.
    expect(document.querySelector('[data-task-section="starred:medium"] [data-task-sortable="3"]')).not.toBeNull()
    expect(shownSections()).toEqual(["starred:high", "starred:medium"])
    await waitFor(() => expect(api.moveTask).toHaveBeenCalledWith(3, { before: 2 }))
    await act(async () => { save.resolve(undefined) })
  })

  it("State sort: bands name the states; a drag into the other state sets it through the state API, with an undo", async () => {
    setPrefs({ sort: "state", pinInProgress: false })
    vi.mocked(api.tasks).mockResolvedValue([
      task(4, { title: "star four", starred: true }),
      task(1, { title: "alpha one", state: "in_progress" }),
      task(2, { title: "beta two" }),
      task(3, { title: "gamma" }),
    ])
    const save = deferred<undefined>()
    vi.mocked(api.moveTask).mockReturnValue(save.promise as never)
    vi.mocked(api.setTaskState).mockResolvedValue(task(2, { title: "beta two", state: "in_progress", undo_event_id: 77 }))
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("gamma")
    const shownSections = () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-task-section]")).map((s) => s.dataset.taskSection)
    expect(shownSections()).toEqual(["starred", "state:in_progress", "state:not_started"])

    const grip = screen.getByRole("button", { name: "Drag to reorder beta two" })
    lifted = grip.closest<HTMLElement>("[data-task-sortable]")
    act(() => grip.focus())
    fireEvent.keyDown(grip, { code: "Space", key: " " })
    const overlay = await screen.findByTestId("task-drag-overlay")
    const tags = Array.from(document.querySelectorAll<HTMLElement>("[data-task-band-tag]")).map((t) => t.textContent)
    expect(tags).toEqual(["★ Starred", "In progress", "Not started"])
    // Up onto alpha one: In progress.
    fireEvent.keyDown(grip, { code: "ArrowUp", key: "ArrowUp" })
    await waitFor(() => expect(overlay.querySelector("[data-task-drop-hint]")).toHaveTextContent("Set state: In progress"))
    expect(document.querySelectorAll("[data-task-drop-hint]")).toHaveLength(1)

    fireEvent.keyDown(grip, { code: "Space", key: " " })
    await waitFor(() => expect(api.setTaskState).toHaveBeenCalledWith(2, "in_progress"))
    // Already in its new section while the save is in flight.
    expect(document.querySelector('[data-task-section="state:in_progress"] [data-task-sortable="2"]')).not.toBeNull()
    expect(api.updateTask).not.toHaveBeenCalled()
    await waitFor(() => expect(api.moveTask).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.moveTask).mock.calls[0][0]).toBe(2)
    await act(async () => { save.resolve(undefined) })
    expect(await screen.findByText("Marked “beta two” in progress")).toBeInTheDocument()
  })

  it("State sort: a starred task dragged into Not started is unstarred, its state unchanged", async () => {
    setPrefs({ sort: "state" })
    vi.mocked(api.tasks).mockResolvedValue([
      task(4, { title: "star four", starred: true }),
      task(2, { title: "beta two" }),
    ])
    vi.mocked(api.moveTask).mockResolvedValue(undefined as never)
    vi.mocked(api.updateTask).mockResolvedValue(undefined as never)
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    await drag("star four", "ArrowDown")
    await waitFor(() => expect(api.moveTask).toHaveBeenCalledTimes(1))
    expect(api.updateTask).toHaveBeenCalledWith(4, { starred: false })
    expect(api.setTaskState).not.toHaveBeenCalled()
  })

  it("Custom sort: reorders through mutations.move", async () => {
    vi.mocked(api.moveTask).mockResolvedValue(undefined as never)
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    await drag("alpha one", "ArrowDown")
    await waitFor(() => expect(api.moveTask).toHaveBeenCalledWith(1, { after: 2 }))
    expect(api.updateTask).not.toHaveBeenCalled()
  })

  it("Priority sort: a drag into another non-empty group patches priority and places it", async () => {
    setPrefs({ sort: "priority" })
    vi.mocked(api.tasks).mockResolvedValue([
      task(1, { title: "alpha one", priority: "high" }),
      task(2, { title: "beta two", priority: "medium" }),
    ])
    vi.mocked(api.moveTask).mockResolvedValue(undefined as never)
    vi.mocked(api.updateTask).mockResolvedValue(undefined as never)
    wrap(<TaskList scope={{ kind: "all" }} />)
    await screen.findByText("beta two")
    await drag("alpha one", "ArrowDown")
    await waitFor(() => expect(api.moveTask).toHaveBeenCalledTimes(1))
    expect(api.moveTask).toHaveBeenCalledWith(1, { before: 2 })
    expect(api.updateTask).toHaveBeenCalledWith(1, { priority: "medium" })
  })
})

describe("dropPlanFor", () => {
  const prefs = { sort: "custom", showCompleted: false, includeArchived: false, pinInProgress: false, pinStarred: true } as const
  const sections = buildSections([task(1), task(2), task(3), task(4, { starred: true })], prefs, [])

  it("moves down within a section: lands where the item it is over was", () => {
    // 1 over 3: arrayMove gives 2,3,1 → after 3.
    expect(dropPlanFor(sections, taskDraggableId(1), taskDraggableId(3), false)).toEqual({ place: { after: 3 } })
  })

  it("moves up within a section", () => {
    expect(dropPlanFor(sections, taskDraggableId(3), taskDraggableId(1), false)).toEqual({ place: { before: 1 } })
  })

  it("dropping on itself is a no-op", () => {
    expect(dropPlanFor(sections, taskDraggableId(2), taskDraggableId(2), false)).toEqual({})
  })

  it("into starred, over a task, stars it and places it next to that task", () => {
    expect(dropPlanFor(sections, taskDraggableId(2), taskDraggableId(4), false)).toEqual({
      place: { before: 4 }, patch: { starred: true },
    })
    expect(dropPlanFor(sections, taskDraggableId(2), taskDraggableId(4), true)).toEqual({
      place: { after: 4 }, patch: { starred: true },
    })
  })

  it("dropIndicatorFor marks the row the plan places against, on the side it lands", () => {
    expect(dropIndicatorFor(sections, taskDraggableId(2), taskDraggableId(4), false)).toMatchObject({ section: "starred", id: 4, edge: "before" })
    expect(dropIndicatorFor(sections, taskDraggableId(2), taskDraggableId(4), true)).toMatchObject({ section: "starred", id: 4, edge: "after" })
    expect(dropIndicatorFor(sections, taskDraggableId(4), taskDraggableId(3), true)).toMatchObject({ section: "rest", id: 3, edge: "after" })
  })

  it("dropIndicatorFor marks nothing within a section, or for a drop that goes nowhere", () => {
    expect(dropIndicatorFor(sections, taskDraggableId(1), taskDraggableId(3), false)).toBeNull()
    expect(dropIndicatorFor(sections, taskDraggableId(1), "nope", false)).toBeNull()
  })

  it("dropIndicatorFor carries the plan's patch, and dropHint words it", () => {
    expect(dropIndicatorFor(sections, taskDraggableId(2), taskDraggableId(4), false)?.patch).toEqual({ starred: true })
    expect(dropHint({ priority: "high" })).toBe("Set priority: High")
    expect(dropHint({ priority: "none" })).toBe("Remove priority")
    expect(dropHint({ starred: true })).toBe("Star")
    expect(dropHint({ starred: false, priority: "low" })).toBe("Unstar · Set priority: Low")
    expect(dropHint(undefined)).toBeUndefined()
    expect(dropHint({})).toBeUndefined()
  })

  it("Priority sort: patches star and priority by the starred group or priority group it lands in", () => {
    const ps = buildSections([
      task(1, { starred: true, priority: "high" }), task(2, { starred: true, priority: "medium" }),
      task(3, { starred: true, priority: "low" }), task(4, { priority: "low" }), task(5, { priority: "medium" }),
    ], { ...prefs, sort: "priority" }, [])
    const plan = (a: number, o: number) => dropPlanFor(ps, taskDraggableId(a), taskDraggableId(o), false)
    expect(plan(4, 2)).toEqual({ place: { before: 2 }, patch: { starred: true, priority: "medium" } })
    expect(plan(1, 3)).toEqual({ place: { before: 3 }, patch: { priority: "low" } })
    expect(plan(3, 4)).toEqual({ place: { before: 4 }, patch: { starred: false } })
    expect(plan(1, 5)).toEqual({ place: { before: 5 }, patch: { starred: false, priority: "medium" } })
    expect(dropHint(plan(4, 2).patch)).toBe("Star · Set priority: Medium")
    expect(dropHint(plan(3, 4).patch)).toBe("Unstar")
  })

  it("State sort: patches star and state by the section it lands in, and dropHint words it", () => {
    const ss = buildSections([
      task(1, { starred: true, state: "in_progress" }), task(2, { starred: true }),
      task(3, { state: "in_progress" }), task(4), task(5),
    ], { ...prefs, sort: "state" }, [])
    const plan = (a: number, o: number, below = false) => dropPlanFor(ss, taskDraggableId(a), taskDraggableId(o), below)
    expect(plan(4, 3, true)).toEqual({ place: { after: 3 }, patch: { state: "in_progress" } })
    expect(plan(3, 4)).toEqual({ place: { before: 4 }, patch: { state: "not_started" } })
    // Starred shows in progress first: [1, 2], so over 2 lands after 1.
    expect(plan(4, 2)).toEqual({ place: { after: 1 }, patch: { starred: true } })
    expect(plan(1, 4)).toEqual({ place: { before: 4 }, patch: { starred: false, state: "not_started" } })
    expect(plan(2, 4)).toEqual({ place: { before: 4 }, patch: { starred: false } })
    expect(dropHint(plan(4, 3, true).patch)).toBe("Set state: In progress")
    expect(dropHint(plan(4, 2).patch)).toBe("Star")
    expect(dropHint(plan(1, 4).patch)).toBe("Unstar · Set state: Not started")
    expect(dropIndicatorFor(ss, taskDraggableId(4), taskDraggableId(3), true)).toMatchObject({
      section: "state:in_progress", id: 3, edge: "after", patch: { state: "in_progress" },
    })
  })

  it("ignores unknown ids", () => {
    expect(dropPlanFor(sections, taskDraggableId(1), "nope", false)).toEqual({})
    expect(dropPlanFor(sections, "nope", taskDraggableId(1), false)).toEqual({})
  })
})

describe("TaskList create target", () => {
  it("with a selected resource, lists the worktree's tasks but creates new ones in the resource", async () => {
    vi.mocked(api.tasks).mockResolvedValue([])
    const create = vi.mocked(api.createTask).mockResolvedValue({ id: 9 } as never)
    wrap(<TaskList scope={{ kind: "worktree", path: "/wt" }} selectedResource={{ type: "pr", id: "o/r#1" }} />)
    expect(api.tasks).toHaveBeenCalledWith({ kind: "worktree", path: "/wt" }, expect.anything())
    const input = screen.getByRole("textbox", { name: "New task" })
    expect(input).toHaveAttribute("placeholder", "Add a task to this PR…")
    await userEvent.type(input, "Chase review{Enter}")
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: "Chase review", type: "pr", id: "o/r#1" })))
    expect(create.mock.calls[0][0]).not.toHaveProperty("path")
  })

  it("without a selection creates in the list's own scope", async () => {
    vi.mocked(api.tasks).mockResolvedValue([])
    const create = vi.mocked(api.createTask).mockResolvedValue({ id: 9 } as never)
    wrap(<TaskList scope={{ kind: "worktree", path: "/wt" }} />)
    expect(screen.getByRole("textbox", { name: "New task" })).toHaveAttribute("placeholder", "Add a task to this worktree…")
    await userEvent.type(screen.getByRole("textbox", { name: "New task" }), "Tidy{Enter}")
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ path: "/wt" })))
  })
})
