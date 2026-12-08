import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MantineProvider } from "@mantine/core"
import { MacSteerPrompt } from "./MacSteerPrompt"
import { PROMPT_ATTR } from "./CmuxFollower"

afterEach(cleanup)

const show = (reason: "unsaved" | "modal", onGo = vi.fn(), onStay = vi.fn()) =>
  render(
    <MantineProvider>
      <MacSteerPrompt pending={{ path: "/worktree/b", reason }} onGo={onGo} onStay={onStay} />
    </MantineProvider>,
  )

describe("MacSteerPrompt", () => {
  it("renders nothing without a pending steer", () => {
    render(
      <MantineProvider>
        <MacSteerPrompt pending={null} onGo={vi.fn()} onStay={vi.fn()} />
      </MantineProvider>,
    )
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("titles the prompt by why it asked", async () => {
    show("unsaved")
    expect(await screen.findByText("Unsaved changes")).toBeTruthy()
    cleanup()
    show("modal")
    expect(await screen.findByText("A modal is open")).toBeTruthy()
  })

  it("marks itself so modalOpen ignores it", async () => {
    show("unsaved")
    const dialog = await screen.findByRole("dialog")
    expect(dialog.closest(`[${PROMPT_ATTR}]`)).not.toBeNull()
  })

  it("reports each answer", async () => {
    const onGo = vi.fn()
    const onStay = vi.fn()
    show("unsaved", onGo, onStay)
    await userEvent.click(await screen.findByRole("button", { name: "Stay here" }))
    expect(onStay).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole("button", { name: "Go anyway" }))
    expect(onGo).toHaveBeenCalledTimes(1)
  })
})
