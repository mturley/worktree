import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MantineProvider } from "@mantine/core"
import { CmuxWorkspaceTitles } from "./CmuxWorkspaceHeader"
import { api } from "../api/client"
import type { CmuxResponse } from "../api/types"

const IN_CMUX: CmuxResponse = {
  available: true,
  matches: {
    "/wt/a": [
      { ref: "workspace:1", title: "first", color: "#AD1457", selected: false },
      { ref: "workspace:2", title: "second", selected: false },
    ],
  },
}

// The cmux query is seeded, so the data is there on the first render: a
// test that expects nothing is looking at the gate, not at a pending query.
function renderTitles(response: CmuxResponse, props: Partial<Parameters<typeof CmuxWorkspaceTitles>[0]> = {}) {
  vi.spyOn(api, "cmux").mockResolvedValue(response)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(["cmux"], response)
  return render(
    <MantineProvider>
      <QueryClientProvider client={qc}>
        <CmuxWorkspaceTitles path="/wt/a" {...props} />
      </QueryClientProvider>
    </MantineProvider>,
  )
}

describe("CmuxWorkspaceTitles", () => {
  beforeEach(() => vi.restoreAllMocks())

  it("wraps by default, as the detail header needs", () => {
    renderTitles(IN_CMUX)
    const title = screen.getByText("first")
    expect(title).toHaveStyle({ overflowWrap: "anywhere" })
    expect(title).not.toHaveAttribute("data-line-clamp")
  })

  it("truncates when asked, as a strip entry needs", () => {
    renderTitles(IN_CMUX, { overflow: "truncate" })
    const title = screen.getByText("first")
    expect(title).toHaveAttribute("data-line-clamp", "true")
    expect(title).not.toHaveStyle({ overflowWrap: "anywhere" })
  })

  it("renders every match by default", () => {
    renderTitles(IN_CMUX)
    expect(screen.getByText("first")).toBeInTheDocument()
    expect(screen.getByText("second")).toBeInTheDocument()
  })

  it("renders the page headline size by default and a smaller one when asked", () => {
    const { unmount } = renderTitles(IN_CMUX)
    expect(screen.getByText("first").tagName).toBe("H4")
    unmount()
    renderTitles(IN_CMUX, { order: 6 })
    expect(screen.getByText("first").tagName).toBe("H6")
  })

  it("renders only the first match when max is 1", () => {
    renderTitles(IN_CMUX, { max: 1 })
    expect(screen.getByText("first")).toBeInTheDocument()
    expect(screen.queryByText("second")).toBeNull()
  })

  it("renders nothing outside cmux, even when matches are cached", () => {
    const { container } = renderTitles({ ...IN_CMUX, available: false })
    expect(container.querySelector("h4")).toBeNull()
    expect(screen.queryByText("first")).toBeNull()
  })
})
