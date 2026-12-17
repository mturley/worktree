import { afterEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MantineProvider } from "@mantine/core"
import { createRef } from "react"
import { TaskQuickAdd, type TaskQuickAddHandle } from "./TaskQuickAdd"

afterEach(cleanup)

/**
 * A click as WebKit (Safari, the cmux browser pane) does it: buttons take no
 * focus, so unless mousedown's default is prevented the input blurs to the
 * body before the click lands.
 */
function webkitClick(el: HTMLElement, input: HTMLElement) {
  const notPrevented = fireEvent.mouseDown(el)
  if (notPrevented) act(() => input.blur())
  fireEvent.mouseUp(el)
  fireEvent.click(el)
}

describe("TaskQuickAdd under WebKit focus rules", () => {
  it("clicking the star while the input is focused and empty keeps the row open and toggles the star", () => {
    render(<MantineProvider><TaskQuickAdd onAdd={vi.fn().mockResolvedValue(undefined)} /></MantineProvider>)
    const input = screen.getByRole("textbox", { name: "New task" })
    act(() => input.focus())
    webkitClick(screen.getByRole("button", { name: "Star new task" }), input)
    // A fixed label; aria-pressed carries the state.
    expect(screen.getByRole("button", { name: "Star new task" })).toHaveAttribute("aria-pressed", "true")
    expect(input).toHaveFocus()
  })

  it("pressing Add keeps focus in the input, and the click adds the task", () => {
    const onAdd = vi.fn().mockResolvedValue(undefined)
    render(<MantineProvider><TaskQuickAdd onAdd={onAdd} /></MantineProvider>)
    const input = screen.getByRole("textbox", { name: "New task" })
    act(() => input.focus())
    fireEvent.change(input, { target: { value: "x" } })
    const add = screen.getByRole("button", { name: "Add" })
    // Default prevented: the press never takes focus from the input.
    expect(fireEvent.mouseDown(add)).toBe(false)
    webkitClick(add, input)
    expect(input).toHaveFocus()
    expect(onAdd).toHaveBeenCalledWith({ title: "x", priority: "none", starred: false, state: "not_started" })
  })

  it("Add & open keeps focus on press, creates the task, then opens the new id", async () => {
    const onAdd = vi.fn().mockResolvedValue({ id: 42 })
    const onOpen = vi.fn()
    render(<MantineProvider><TaskQuickAdd onAdd={onAdd} onOpen={onOpen} /></MantineProvider>)
    const input = screen.getByRole("textbox", { name: "New task" })
    act(() => input.focus())
    fireEvent.change(input, { target: { value: "y" } })
    const addOpen = screen.getByRole("button", { name: "Add & open" })
    expect(fireEvent.mouseDown(addOpen)).toBe(false)
    webkitClick(addOpen, input)
    expect(onAdd).toHaveBeenCalledWith({ title: "y", priority: "none", starred: false, state: "not_started" })
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(42))
    expect(input).toHaveValue("")
  })

  it("Enter adds and stays: it never opens", async () => {
    const onAdd = vi.fn().mockResolvedValue({ id: 42 })
    const onOpen = vi.fn()
    render(<MantineProvider><TaskQuickAdd onAdd={onAdd} onOpen={onOpen} /></MantineProvider>)
    const input = screen.getByRole("textbox", { name: "New task" })
    act(() => input.focus())
    fireEvent.change(input, { target: { value: "z" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(input).toHaveValue(""))
    expect(onAdd).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
    expect(input).toHaveFocus()
  })

  it("a failed Add & open keeps the text and opens nothing", async () => {
    const onAdd = vi.fn().mockRejectedValue(new Error("nope"))
    const onOpen = vi.fn()
    render(<MantineProvider><TaskQuickAdd onAdd={onAdd} onOpen={onOpen} /></MantineProvider>)
    const input = screen.getByRole("textbox", { name: "New task" })
    act(() => input.focus())
    fireEvent.change(input, { target: { value: "w" } })
    webkitClick(screen.getByRole("button", { name: "Add & open" }), input)
    await waitFor(() => expect(onAdd).toHaveBeenCalled())
    await waitFor(() => expect(input).not.toHaveAttribute("readonly"))
    expect(input).toHaveValue("w")
    expect(onOpen).not.toHaveBeenCalled()
  })

  it("without onOpen there is no Add & open", () => {
    render(<MantineProvider><TaskQuickAdd onAdd={vi.fn()} /></MantineProvider>)
    const input = screen.getByRole("textbox", { name: "New task" })
    act(() => input.focus())
    fireEvent.change(input, { target: { value: "v" } })
    expect(screen.queryByRole("button", { name: "Add & open" })).toBeNull()
  })
})

describe("TaskQuickAdd priority", () => {
  it("shows each priority's glyph in the options and beside the chosen value", async () => {
    render(<MantineProvider><TaskQuickAdd onAdd={vi.fn().mockResolvedValue(undefined)} /></MantineProvider>)
    act(() => screen.getByRole("textbox", { name: "New task" }).focus())
    const select = screen.getByRole("textbox", { name: "New task priority" })
    // "No priority", not the shared PRIORITY_LABEL's bare "None": the closed
    // Select carries no label of its own.
    expect(select).toHaveValue("No priority")
    fireEvent.click(select)
    expect(await screen.findByRole("option", { name: "No priority" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "None" })).toBeNull()
    // No mark, so the closed input holds no empty glyph space...
    const section = () => select.closest(".mantine-Select-root, .mantine-InputWrapper-root")!.querySelector("[data-position=left]")
    expect(section()).toBeNull()
    // ...while the options keep the column that lines their labels up: an
    // empty glyph span of the mark's width, as High's holds "!!!".
    const glyph = (name: string) =>
      screen.getByRole("option", { name }).querySelector<HTMLElement>("[aria-hidden]")
    expect(glyph("No priority")).not.toBeNull()
    expect(glyph("No priority")).toHaveTextContent("")
    expect(glyph("No priority")!.style.width).toBe(glyph("High")!.style.width)
    expect(await screen.findByRole("option", { name: /High/ })).toHaveTextContent("!!!")
    expect(screen.getByRole("option", { name: /Medium/ })).toHaveTextContent("!!")
    fireEvent.click(screen.getByRole("option", { name: /High/ }))
    // The chosen value's glyph sits in the input's left section.
    const left = select.closest(".mantine-Select-root, .mantine-InputWrapper-root")!.querySelector("[data-position=left]")
    expect(left).toHaveTextContent("!!!")
  })
})

describe("TaskQuickAdd target", () => {
  it("names where the task goes: placeholder, and tooltips on Add and Add & open", async () => {
    render(<MantineProvider><TaskQuickAdd onAdd={vi.fn().mockResolvedValue(undefined)} onOpen={vi.fn()} target="this PR" /></MantineProvider>)
    const input = screen.getByRole("textbox", { name: "New task" })
    expect(input).toHaveAttribute("placeholder", "Add a task to this PR…")
    act(() => input.focus())
    fireEvent.change(input, { target: { value: "x" } })
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Add" }))
    expect(await screen.findByText("Add to this PR")).toBeInTheDocument()
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Add & open" }))
    expect(await screen.findByText("Add to this PR and open it")).toBeInTheDocument()
  })

  it("without a target keeps the plain placeholder", () => {
    render(<MantineProvider><TaskQuickAdd onAdd={vi.fn().mockResolvedValue(undefined)} /></MantineProvider>)
    expect(screen.getByRole("textbox", { name: "New task" })).toHaveAttribute("placeholder", "Add a task…")
  })
})

describe("TaskQuickAdd status", () => {
  it("defaults to Not started and creates an in-progress task once In progress is picked", async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined)
    render(<MantineProvider><TaskQuickAdd onAdd={onAdd} /></MantineProvider>)
    const input = screen.getByRole("textbox", { name: "New task" })
    act(() => input.focus())
    const select = screen.getByRole("textbox", { name: "New task status" })
    expect(select).toHaveValue("Not started")
    // Status, then the star, then priority.
    const star = screen.getByRole("button", { name: "Star new task" })
    expect(select.compareDocumentPosition(star)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(star.compareDocumentPosition(screen.getByRole("textbox", { name: "New task priority" })))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    fireEvent.click(select)
    // Done is never offered: nothing is created completed.
    expect(await screen.findByRole("option", { name: /In progress/ })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: /Done/ })).toBeNull()
    fireEvent.click(screen.getByRole("option", { name: /In progress/ }))
    fireEvent.change(input, { target: { value: "x" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith({ title: "x", priority: "none", starred: false, state: "in_progress" }))
    // Kept for the next task, as the star and the priority are.
    expect(screen.getByRole("textbox", { name: "New task status" })).toHaveValue("In progress")
  })

  it("is hidden until the row is focused", () => {
    render(<MantineProvider><TaskQuickAdd onAdd={vi.fn()} /></MantineProvider>)
    expect(screen.queryByRole("textbox", { name: "New task status" })).toBeNull()
  })
})

describe("TaskQuickAdd handleRef", () => {
  it("focuses the input, which opens the controls", () => {
    const ref = createRef<TaskQuickAddHandle>()
    render(<MantineProvider><TaskQuickAdd onAdd={vi.fn()} handleRef={ref} /></MantineProvider>)
    expect(screen.queryByRole("button", { name: "Star new task" })).toBeNull()
    act(() => ref.current!.focus())
    expect(screen.getByRole("textbox", { name: "New task" })).toHaveFocus()
    expect(screen.getByRole("button", { name: "Star new task" })).toBeInTheDocument()
  })
})
