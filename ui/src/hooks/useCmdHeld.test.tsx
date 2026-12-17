import { afterEach, describe, expect, it } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useCmdHeld } from "./useCmdHeld"

function Held({ enabled = true }: { enabled?: boolean }) {
  return <span data-testid="held">{String(useCmdHeld(enabled))}</span>
}

const held = () => screen.getByTestId("held").textContent

afterEach(cleanup)

describe("useCmdHeld", () => {
  it("follows metaKey down and up", () => {
    render(<Held />)
    expect(held()).toBe("false")
    fireEvent.keyDown(window, { key: "Meta", metaKey: true })
    expect(held()).toBe("true")
    // The keyup of Cmd itself reports the modifier already gone.
    fireEvent.keyUp(window, { key: "Meta", metaKey: false })
    expect(held()).toBe("false")
  })

  it("stays held through a keystroke taken with it, and ends with the one that releases it", () => {
    render(<Held />)
    // A Cmd pressed before this mounted is still reported by the next event.
    fireEvent.keyDown(window, { key: "2", metaKey: true })
    expect(held()).toBe("true")
    fireEvent.keyUp(window, { key: "2", metaKey: true })
    expect(held()).toBe("true")
    fireEvent.keyUp(window, { key: "Meta", metaKey: false })
    expect(held()).toBe("false")
  })

  it("ends on a blur or a hidden document, whose keyup never arrives", () => {
    const view = render(<Held />)
    fireEvent.keyDown(window, { key: "Meta", metaKey: true })
    fireEvent.blur(window)
    expect(held()).toBe("false")
    fireEvent.keyDown(window, { key: "Meta", metaKey: true })
    expect(held()).toBe("true")
    fireEvent(document, new Event("visibilitychange"))
    expect(held()).toBe("false")
    // Disabled: nothing is watched, and anything held is let go.
    fireEvent.keyDown(window, { key: "Meta", metaKey: true })
    view.rerender(<Held enabled={false} />)
    expect(held()).toBe("false")
    fireEvent.keyDown(window, { key: "Meta", metaKey: true })
    expect(held()).toBe("false")
  })
})
