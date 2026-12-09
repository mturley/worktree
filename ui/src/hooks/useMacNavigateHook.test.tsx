import { useEffect } from "react"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MantineProvider, Modal } from "@mantine/core"
import { Router } from "wouter"
import { useHomeLocation } from "../lib/useHomeLocation"
import { useUnsavedChanges } from "../lib/unsavedChanges"
import { useMacNavigateHook } from "./useMacNavigateHook"
import { MacSteerPrompt } from "../components/MacSteerPrompt"
import { modalOpen } from "../components/CmuxFollower"
import { FOLLOW_CMUX_KEY, setFollowCmux } from "./useFollowCmux"

function Host() {
  const { pending, go, stay } = useMacNavigateHook()
  return <MacSteerPrompt pending={pending} onGo={go} onStay={stay} />
}

function Dirty() {
  useUnsavedChanges(true)
  return null
}

function PageModal() {
  return (
    <Modal opened onClose={() => {}} title="Page modal">
      body
    </Modal>
  )
}

const mount = (extra?: React.ReactNode) =>
  render(
    <MantineProvider>
      <Router hook={useHomeLocation}>
        <Host />
        {extra}
      </Router>
    </MantineProvider>,
  )

beforeEach(() => {
  window.sessionStorage.clear()
  window.history.replaceState({}, "", "/")
})
afterEach(() => {
  cleanup()
  delete window.__worktreeNavigate
})

describe("useMacNavigateHook", () => {
  it("installs the hook while mounted and removes it on unmount", () => {
    expect(window.__worktreeNavigate).toBeUndefined()
    const { unmount } = mount()
    expect(typeof window.__worktreeNavigate).toBe("function")
    unmount()
    expect("__worktreeNavigate" in window).toBe(false)
  })

  it("only removes the hook it installed", () => {
    const { unmount } = mount()
    const newer = () => true
    window.__worktreeNavigate = newer
    unmount()
    expect(window.__worktreeNavigate).toBe(newer)
  })

  it("navigates straight away when nothing is dirty and no modal is open", () => {
    window.history.replaceState({}, "", "/worktree/%2Fhome%2Fa?home=%2Fhome%2Fa")
    mount()
    let result: boolean | undefined
    act(() => {
      result = window.__worktreeNavigate?.("/worktree/b")
    })
    expect(result).toBe(true)
    expect(window.location.pathname).toBe("/worktree/b")
    expect(new URLSearchParams(window.location.search).get("home")).toBe("/home/a")
    expect(screen.queryByText("Unsaved changes")).toBeNull()
  })

  it("pushes a history entry rather than replacing one", () => {
    mount()
    const before = window.history.length
    act(() => {
      window.__worktreeNavigate?.("/worktree/a")
    })
    expect(window.history.length).toBe(before + 1)
    act(() => {
      window.__worktreeNavigate?.("/worktree/b")
    })
    expect(window.history.length).toBe(before + 2)
  })

  it("steering to the current path pushes nothing and reports success", () => {
    window.history.replaceState({}, "", "/worktree/a")
    mount()
    const before = window.history.length
    let result: boolean | undefined
    act(() => {
      result = window.__worktreeNavigate?.("/worktree/a")
    })
    expect(result).toBe(true)
    expect(window.history.length).toBe(before)
  })

  it("steering to the current path never prompts, even with unsaved changes", () => {
    window.history.replaceState({}, "", "/worktree/a")
    mount(<Dirty />)
    let result: boolean | undefined
    act(() => {
      result = window.__worktreeNavigate?.("/worktree/a")
    })
    expect(result).toBe(true)
    expect(screen.queryByText("Unsaved changes")).toBeNull()
  })

  it("steering to the identical path with a query pushes nothing and never prompts", () => {
    window.history.replaceState({}, "", "/?task=7")
    mount(<Dirty />)
    const before = window.history.length
    let result: boolean | undefined
    act(() => {
      result = window.__worktreeNavigate?.("/?task=7")
    })
    expect(result).toBe(true)
    expect(window.history.length).toBe(before)
    expect(screen.queryByText("Unsaved changes")).toBeNull()
  })

  it("ignores the home param the window carries and the steer does not", () => {
    window.history.replaceState({}, "", "/?resource=r1&event=e1&home=%2Fhome%2Fa")
    mount(<Dirty />)
    const before = window.history.length
    let result: boolean | undefined
    act(() => {
      result = window.__worktreeNavigate?.("/?resource=r1&event=e1")
    })
    expect(result).toBe(true)
    expect(window.history.length).toBe(before)
    expect(screen.queryByText("Unsaved changes")).toBeNull()
  })

  it("does not care about query parameter order", () => {
    window.history.replaceState({}, "", "/?event=e1&resource=r1&home=%2Fhome%2Fa")
    mount()
    const before = window.history.length
    act(() => {
      window.__worktreeNavigate?.("/?resource=r1&event=e1")
    })
    expect(window.history.length).toBe(before)
  })

  it("navigates when only the query differs", () => {
    window.history.replaceState({}, "", "/?task=7&home=%2Fhome%2Fa")
    mount()
    let result: boolean | undefined
    act(() => {
      result = window.__worktreeNavigate?.("/?task=8")
    })
    expect(result).toBe(true)
    expect(new URLSearchParams(window.location.search).get("task")).toBe("8")
  })

  it("navigates in place: the mounted app is not torn down", () => {
    let mounts = 0
    function Probe() {
      useEffect(() => {
        mounts++
      }, [])
      return null
    }
    mount(<Probe />)
    act(() => {
      window.__worktreeNavigate?.("/worktree/a")
    })
    expect(window.location.pathname).toBe("/worktree/a")
    expect(mounts).toBe(1)
  })

  it("prompts instead of navigating when there are unsaved changes", async () => {
    mount(<Dirty />)
    let result: boolean | undefined
    act(() => {
      result = window.__worktreeNavigate?.("/worktree/b")
    })
    expect(result).toBe(false)
    expect(window.location.pathname).toBe("/")
    expect(await screen.findByText("Unsaved changes")).toBeTruthy()
  })

  it("prompts instead of navigating when a modal is open", async () => {
    mount(<PageModal />)
    let result: boolean | undefined
    act(() => {
      result = window.__worktreeNavigate?.("/worktree/b")
    })
    expect(result).toBe(false)
    expect(window.location.pathname).toBe("/")
    expect(await screen.findByText("A modal is open")).toBeTruthy()
  })

  it("navigates on 'Go anyway'", async () => {
    mount(<Dirty />)
    act(() => {
      window.__worktreeNavigate?.("/worktree/b")
    })
    await userEvent.click(await screen.findByRole("button", { name: "Go anyway" }))
    expect(window.location.pathname).toBe("/worktree/b")
    await waitFor(() => expect(screen.queryByText("Unsaved changes")).toBeNull())
  })

  it("drops the steer when the prompt is declined, and does not apply it later", async () => {
    const { rerender } = mount(<Dirty />)
    act(() => {
      window.__worktreeNavigate?.("/worktree/b")
    })
    await userEvent.click(await screen.findByRole("button", { name: "Stay here" }))
    expect(window.location.pathname).toBe("/")
    rerender(
      <MantineProvider>
        <Router hook={useHomeLocation}>
          <Host />
        </Router>
      </MantineProvider>,
    )
    expect(window.location.pathname).toBe("/")
    await waitFor(() => expect(screen.queryByRole("button", { name: "Go anyway" })).toBeNull())
    expect(window.location.pathname).toBe("/")
  })

  it("does not turn follow-cmux off when declined", async () => {
    setFollowCmux(true)
    mount(<Dirty />)
    act(() => {
      window.__worktreeNavigate?.("/worktree/b")
    })
    await userEvent.click(await screen.findByRole("button", { name: "Stay here" }))
    expect(window.sessionStorage.getItem(FOLLOW_CMUX_KEY)).toBe("true")
  })

  it("its own prompt does not count as an open modal", async () => {
    mount(<Dirty />)
    act(() => {
      window.__worktreeNavigate?.("/worktree/b")
    })
    await screen.findByText("Unsaved changes")
    expect(modalOpen()).toBe(false)
  })
})
