import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render } from "@testing-library/react"
import { hotkeyTarget, useRecentsHotkeys } from "./useRecentsHotkeys"

function Strip({
  paths,
  active,
  go,
  enabled = true,
}: {
  paths: string[]
  active?: string
  go: (path: string) => void
  enabled?: boolean
}) {
  useRecentsHotkeys(paths, active, go, enabled)
  return <div />
}

afterEach(() => {
  cleanup()
  document.body.innerHTML = ""
})

describe("hotkeyTarget", () => {
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
    ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent

  it("maps Cmd+1..9, and Ctrl+1..9, to that entry", () => {
    expect(hotkeyTarget(key("1", { metaKey: true }), 9, 3)).toBe(0)
    expect(hotkeyTarget(key("8", { metaKey: true }), 9, 3)).toBe(7)
    // Pins are exempt from the 8-unpinned cap, so a ninth tab is reachable.
    expect(hotkeyTarget(key("9", { metaKey: true }), 9, 3)).toBe(8)
    expect(hotkeyTarget(key("2", { ctrlKey: true }), 9, 3)).toBe(1)
  })

  it("ignores a number past the end, 0, and a bare or badly modified digit", () => {
    expect(hotkeyTarget(key("7", { metaKey: true }), 4, 0)).toBeNull()
    // The tenth tab and beyond are the mouse's: no key names them.
    expect(hotkeyTarget(key("9", { metaKey: true }), 8, 0)).toBeNull()
    expect(hotkeyTarget(key("0", { metaKey: true }), 10, 0)).toBeNull()
    expect(hotkeyTarget(key("2"), 8, 0)).toBeNull()
    expect(hotkeyTarget(key("2", { metaKey: true, shiftKey: true }), 8, 0)).toBeNull()
    expect(hotkeyTarget(key("2", { metaKey: true, altKey: true }), 8, 0)).toBeNull()
    expect(hotkeyTarget(key("2", { metaKey: true, ctrlKey: true }), 8, 0)).toBeNull()
  })

  it("rotates on Ctrl+Tab and back on Ctrl+Shift+Tab, wrapping at both ends", () => {
    expect(hotkeyTarget(key("Tab", { ctrlKey: true }), 3, 0)).toBe(1)
    expect(hotkeyTarget(key("Tab", { ctrlKey: true }), 3, 2)).toBe(0)
    expect(hotkeyTarget(key("Tab", { ctrlKey: true, shiftKey: true }), 3, 1)).toBe(0)
    expect(hotkeyTarget(key("Tab", { ctrlKey: true, shiftKey: true }), 3, 0)).toBe(2)
  })

  it("rotates from off a worktree page into the first entry, or the last going back", () => {
    expect(hotkeyTarget(key("Tab", { ctrlKey: true }), 3, -1)).toBe(0)
    expect(hotkeyTarget(key("Tab", { ctrlKey: true, shiftKey: true }), 3, -1)).toBe(2)
  })

  it("leaves a plain Tab and Cmd+Tab alone", () => {
    expect(hotkeyTarget(key("Tab"), 3, 0)).toBeNull()
    expect(hotkeyTarget(key("Tab", { metaKey: true }), 3, 0)).toBeNull()
    expect(hotkeyTarget(key("Tab", { ctrlKey: true, metaKey: true }), 3, 0)).toBeNull()
  })

  it("has nothing to name with no entries", () => {
    expect(hotkeyTarget(key("1", { metaKey: true }), 0, -1)).toBeNull()
    expect(hotkeyTarget(key("Tab", { ctrlKey: true }), 0, -1)).toBeNull()
  })
})

describe("useRecentsHotkeys", () => {
  const paths = ["/wt/a", "/wt/b", "/wt/c"]

  it("opens the entry a number names and rotates on Ctrl+Tab", () => {
    const go = vi.fn()
    render(<Strip paths={paths} active="/wt/a" go={go} />)
    fireEvent.keyDown(document, { key: "3", metaKey: true })
    expect(go).toHaveBeenCalledWith("/wt/c")
    fireEvent.keyDown(document, { key: "Tab", ctrlKey: true })
    expect(go).toHaveBeenLastCalledWith("/wt/b")
  })

  it("spends the key but navigates nowhere when that entry is already the page", () => {
    const go = vi.fn()
    render(<Strip paths={paths} active="/wt/b" go={go} />)
    fireEvent.keyDown(document, { key: "2", metaKey: true })
    expect(go).not.toHaveBeenCalled()
  })

  it("works while typing, since a modifier cannot be meant as text", () => {
    const go = vi.fn()
    const view = render(
      <>
        <Strip paths={paths} active="/wt/a" go={go} />
        <input aria-label="field" />
      </>,
    )
    const field = view.getByLabelText("field")
    field.focus()
    fireEvent.keyDown(field, { key: "2", metaKey: true })
    expect(go).toHaveBeenCalledWith("/wt/b")
  })

  it("stands aside for an open modal, and while the strip is hidden", () => {
    const go = vi.fn()
    const view = render(
      <>
        <Strip paths={paths} active="/wt/a" go={go} />
        <div role="dialog">a task</div>
      </>,
    )
    fireEvent.keyDown(document, { key: "2", metaKey: true })
    expect(go).not.toHaveBeenCalled()
    view.rerender(<Strip paths={paths} active="/wt/a" go={go} enabled={false} />)
    fireEvent.keyDown(document, { key: "2", metaKey: true })
    expect(go).not.toHaveBeenCalled()
  })

  it("ignores an auto-repeat and a key something else has taken", () => {
    const go = vi.fn()
    render(<Strip paths={paths} active="/wt/a" go={go} />)
    fireEvent.keyDown(document, { key: "2", metaKey: true, repeat: true })
    const taken = new KeyboardEvent("keydown", { key: "2", metaKey: true, cancelable: true })
    taken.preventDefault()
    document.dispatchEvent(taken)
    expect(go).not.toHaveBeenCalled()
  })

  it("follows entries that moved without re-registering its listener", () => {
    const go = vi.fn()
    const add = vi.spyOn(document, "addEventListener")
    const view = render(<Strip paths={paths} active="/wt/a" go={go} />)
    const added = add.mock.calls.filter(([type]) => type === "keydown").length
    view.rerender(<Strip paths={["/wt/c", "/wt/a", "/wt/b"]} active="/wt/a" go={go} />)
    fireEvent.keyDown(document, { key: "1", metaKey: true })
    expect(go).toHaveBeenCalledWith("/wt/c")
    expect(add.mock.calls.filter(([type]) => type === "keydown").length).toBe(added)
  })
})
