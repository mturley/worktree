import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MantineProvider } from "@mantine/core"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { RecentsStrip } from "./RecentsStrip"
import { api } from "../../api/client"
import { clearRecents, closeRecent, setRecentPinned, visitRecent, readRecents } from "../../lib/recents"
import type { CmuxResponse, WorktreeSummary } from "../../api/types"

function wt(path: string, extra: Partial<WorktreeSummary> = {}): WorktreeSummary {
  return {
    path, repo: "r", branch: "b", on_disk: true, resource_count: 0, primary_count: 0,
    latest_event_ts: "", primary_by_type: {}, related_count: 0, focus_resources: [], ...extra,
  }
}

const NO_CMUX: CmuxResponse = { available: false }

function renderStrip(worktrees: WorktreeSummary[], cmux: CmuxResponse = NO_CMUX, at = "/") {
  vi.spyOn(api, "cmux").mockResolvedValue(cmux)
  vi.spyOn(api, "worktrees").mockResolvedValue(worktrees)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // Seeded, so the first render has data: an absent entry is the gate under test, not a pending query.
  qc.setQueryData(["worktrees"], worktrees)
  qc.setQueryData(["cmux"], cmux)
  const loc = memoryLocation({ path: at, record: true })
  const view = render(
    <MantineProvider>
      <QueryClientProvider client={qc}>
        <Router hook={loc.hook}>
          <RecentsStrip />
        </Router>
      </QueryClientProvider>
    </MantineProvider>,
  )
  return { ...view, loc }
}

const ALL = [wt("/wt/a"), wt("/wt/b"), wt("/wt/c")]

function reset() {
  for (const e of readRecents()) closeRecent(e.path)
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  reset()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("RecentsStrip", () => {
  it("renders nothing with no worktree entries", () => {
    renderStrip(ALL)
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
  })

  it("renders nothing with exactly one worktree entry", () => {
    visitRecent("/wt/a")
    renderStrip(ALL)
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
  })

  it("renders Home first and then the entries, pinned ahead of unpinned", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    setRecentPinned("/wt/a", true)
    renderStrip(ALL)
    const links = screen.getAllByRole("link").map((l) => l.getAttribute("href"))
    expect(links).toEqual(["/", "/worktree/%2Fwt%2Fa", "/worktree/%2Fwt%2Fc", "/worktree/%2Fwt%2Fb"])
  })

  it("shows each entry's unread count", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip([wt("/wt/a", { has_unread: true, unread_count: 3 }), wt("/wt/b")])
    expect(screen.getByText("3 unreads")).toBeInTheDocument()
    expect(screen.queryByText(/unread$/)).not.toBeInTheDocument()
  })

  it("shows the cmux workspace label, truncating", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL, {
      available: true,
      matches: { "/wt/a": [{ ref: "workspace:1", title: "My workspace", selected: false }] },
    })
    const title = screen.getByText("My workspace")
    expect(title).toHaveAttribute("data-line-clamp", "true")
  })

  it("falls back to the worktree name outside cmux", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    expect(screen.getByText("a")).toBeInTheDocument()
    expect(screen.getByText("b")).toBeInTheDocument()
  })

  it("falls back to the worktree name for an entry cmux has no workspace for", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL, {
      available: true,
      matches: { "/wt/a": [{ ref: "workspace:1", title: "My workspace", selected: false }] },
    })
    expect(screen.getByText("b")).toBeInTheDocument()
  })

  it("navigates to the bare worktree when its entry is clicked", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    const { loc } = renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fb?x=1")
    fireEvent.click(screen.getByRole("link", { name: /^a/ }))
    expect(loc.history?.at(-1)).toBe("/worktree/%2Fwt%2Fa")
  })

  it("focuses Home when the Home entry is clicked", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    const { loc } = renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fa")
    fireEvent.click(screen.getByRole("link", { name: "All worktrees" }))
    expect(loc.history?.at(-1)).toBe("/")
  })

  it("closes an entry", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    renderStrip(ALL)
    fireEvent.click(screen.getByRole("button", { name: "Close b" }))
    expect(readRecents().map((e) => e.path)).toEqual(["/wt/c", "/wt/a"])
    expect(screen.queryByRole("link", { name: /^b/ })).not.toBeInTheDocument()
  })

  it("has no close or pin on Home", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    expect(screen.getAllByRole("button", { name: /^Close / })).toHaveLength(2)
    expect(screen.getAllByRole("button", { name: /^Pin / })).toHaveLength(2)
  })

  it("pins and unpins an entry", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    fireEvent.click(screen.getByRole("button", { name: "Pin a" }))
    expect(readRecents().find((e) => e.path === "/wt/a")?.pinned).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "Unpin a" }))
    expect(readRecents().find((e) => e.path === "/wt/a")?.pinned).toBe(false)
  })

  it("clears recents, which collapses the strip", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    fireEvent.click(screen.getByRole("button", { name: "Clear recents" }))
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
  })

  it("keeps pinned entries when clearing", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    setRecentPinned("/wt/a", true)
    setRecentPinned("/wt/b", true)
    renderStrip(ALL)
    fireEvent.click(screen.getByRole("button", { name: "Clear recents" }))
    expect(within(document.body).getAllByRole("link")).toHaveLength(3)
    clearRecents()
  })

  // Review Focus 2
  it("skips a pinned entry whose worktree is no longer in the list", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    setRecentPinned("/wt/gone", true)
    renderStrip(ALL)
    const links = screen.getAllByRole("link").map((l) => l.getAttribute("href"))
    expect(links).not.toContain("/worktree/%2Fwt%2Fgone")
    expect(readRecents().some((e) => e.path === "/wt/gone" && e.pinned)).toBe(true)
  })

  it("does not count a skipped entry toward the two", () => {
    visitRecent("/wt/a")
    setRecentPinned("/wt/gone", true)
    renderStrip(ALL)
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
  })
})

describe("RecentsStrip across windows", () => {
  it("picks up a pin made in another window", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    expect(screen.getByRole("button", { name: "Pin a" })).toBeInTheDocument()
    // Another window wrote the pin; this one only hears the storage event.
    window.localStorage.setItem("worktree.recentPins", JSON.stringify(["/wt/a"]))
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "worktree.recentPins" }))
    })
    expect(screen.getByRole("button", { name: "Unpin a" })).toBeInTheDocument()
  })
})
