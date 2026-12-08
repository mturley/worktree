import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"

vi.mock("../SettingsModal", () => ({
  SettingsModal: ({ opened, onClose, target }: { opened: boolean; onClose: () => void; target?: { tab: string } }) => (
    <div data-testid="modal" data-opened={String(opened)} data-tab={target?.tab ?? ""}>
      <button onClick={onClose}>close</button>
    </div>
  ),
}))

import { SettingsProvider } from "./SettingsContext"

const wrap = (url: string) => {
  window.history.replaceState({}, "", url)
  return render(<SettingsProvider><span /></SettingsProvider>)
}
const modal = () => screen.getByTestId("modal")

beforeEach(() => window.history.replaceState({}, "", "/"))
afterEach(cleanup)

describe("SettingsProvider ?settings deep link", () => {
  it("opens Settings from ?settings", () => {
    wrap("/?settings&home=x")
    expect(modal().dataset.opened).toBe("true")
    expect(modal().dataset.tab).toBe("")
    expect(window.location.search).toBe("?home=x")
  })

  it("opens a tab from ?settings=devices", () => {
    wrap("/?settings=devices")
    expect(modal().dataset.opened).toBe("true")
    expect(modal().dataset.tab).toBe("devices")
    expect(window.location.search).toBe("")
  })

  it("ignores an unknown tab", () => {
    wrap("/?settings=bogus")
    expect(modal().dataset.opened).toBe("true")
    expect(modal().dataset.tab).toBe("")
  })

  it("does not open without the param", () => {
    wrap("/?home=x")
    expect(modal().dataset.opened).toBe("false")
    expect(window.location.search).toBe("?home=x")
  })

  // A steer is an in-page pushState into an already-mounted app.
  const steer = (url: string) => act(() => { window.history.pushState({}, "", url) })

  it("opens on a ?settings that arrives after mount", () => {
    wrap("/")
    expect(modal().dataset.opened).toBe("false")
    steer("/?settings")
    expect(modal().dataset.opened).toBe("true")
    expect(window.location.search).toBe("")
  })

  it("opens at the named tab, and with no target for an unknown tab", () => {
    wrap("/")
    steer("/?settings=devices")
    expect(modal().dataset.tab).toBe("devices")
    steer("/?settings=bogus")
    expect(modal().dataset.opened).toBe("true")
    expect(modal().dataset.tab).toBe("")
  })

  it("reopens when ?settings arrives a second time", () => {
    wrap("/")
    steer("/?settings=devices")
    expect(modal().dataset.opened).toBe("true")
    expect(window.location.search).toBe("")
    fireEvent.click(screen.getByText("close"))
    expect(modal().dataset.opened).toBe("false")
    steer("/?settings=general")
    expect(modal().dataset.opened).toBe("true")
    expect(modal().dataset.tab).toBe("general")
    expect(window.location.search).toBe("")
  })

  it("reopens when the identical ?settings value arrives again", () => {
    // Only passes if stripping the param resets the observed search to "" in
    // between; otherwise the second steer is no change and nothing fires.
    wrap("/")
    steer("/?settings=general")
    expect(modal().dataset.opened).toBe("true")
    fireEvent.click(screen.getByText("close"))
    expect(modal().dataset.opened).toBe("false")
    steer("/?settings=general")
    expect(modal().dataset.opened).toBe("true")
    expect(modal().dataset.tab).toBe("general")
  })

  it("does not reopen on a re-render with no param", () => {
    const { rerender } = wrap("/?settings")
    expect(modal().dataset.opened).toBe("true")
    fireEvent.click(screen.getByText("close"))
    expect(modal().dataset.opened).toBe("false")
    rerender(<SettingsProvider><span /></SettingsProvider>)
    expect(modal().dataset.opened).toBe("false")
    expect(window.location.search).toBe("")
  })
})
