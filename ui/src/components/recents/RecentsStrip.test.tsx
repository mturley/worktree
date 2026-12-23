import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MantineProvider } from "@mantine/core"
import { useLayoutEffect } from "react"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { RecentsStrip } from "./RecentsStrip"
import { api } from "../../api/client"
import { RECENTS_CAP, clearRecents, closeRecent, setRecentPinned, visitRecent, readRecents } from "../../lib/recents"
import { usePublishEscLeaves } from "../../lib/escapeHint"
import { recentsStripChrome, setRecentsStripChrome, useRecentsStripChrome, type RecentsStripChrome } from "../../lib/recentsStrip"
import { setViewport } from "../../testing/viewport"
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
/** Ten worktrees: one more than the strip holds, and than the keys reach. */
const TEN = Array.from({ length: 10 }, (_, i) => wt(`/wt/n${i}`))

function reset() {
  for (const e of readRecents()) closeRecent(e.path)
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  reset()
  // The strip is a wide-viewport affordance (see "small viewports" below),
  // and test-setup stubs matchMedia narrow, so every test here says so.
  setViewport("wide")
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
    // From a worktree page, where Home is a link back; on the list itself it
    // is the page's heading instead (see "the Home entry").
    renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fc")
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

  it("moves to the neighbour when the active entry is closed", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    // Entries read most-recent first: c, b, a.
    const { loc } = renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fb")
    fireEvent.click(screen.getByRole("button", { name: "Close b" }))
    expect(loc.history?.at(-1)).toBe("/worktree/%2Fwt%2Fa")
  })

  it("falls back to the entry before it when the active entry is last", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    const { loc } = renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fa")
    fireEvent.click(screen.getByRole("button", { name: "Close a" }))
    expect(loc.history?.at(-1)).toBe("/worktree/%2Fwt%2Fb")
  })

  it("stays put when a different entry is closed", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    const { loc } = renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fc")
    fireEvent.click(screen.getByRole("button", { name: "Close b" }))
    expect(loc.history?.at(-1)).toBe("/worktree/%2Fwt%2Fc")
  })

  it("opens the tab Cmd+2 names, and rotates with Ctrl+Tab, holding its place", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    // Entries read most-recent first: c, b, a.
    const { loc } = renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fc")
    fireEvent.keyDown(document, { key: "2", metaKey: true })
    expect(loc.history?.at(-1)).toBe("/worktree/%2Fwt%2Fb")
    // A tab reached from the bar holds its place, exactly as a click does.
    expect(readRecents().map((e) => e.path)).toEqual(["/wt/c", "/wt/b", "/wt/a"])
    fireEvent.keyDown(document, { key: "Tab", ctrlKey: true })
    expect(loc.history?.at(-1)).toBe("/worktree/%2Fwt%2Fa")
  })

  it("shows each tab's Cmd+number in place of its buttons while Cmd is held", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    renderStrip(ALL)
    expect(screen.queryByText("⌘1")).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: "Meta", metaKey: true })
    // Entries read most-recent first: c, b, a.
    expect(screen.getByText("⌘1")).toBeInTheDocument()
    expect(screen.getByText("⌘3")).toBeInTheDocument()
    // The buttons step aside for them, pins included, and the slot they
    // shared keeps its width.
    expect(screen.queryByRole("button", { name: /^Close / })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^Pin / })).not.toBeInTheDocument()
    fireEvent.keyUp(window, { key: "Meta", metaKey: false })
    expect(screen.queryByText("⌘1")).not.toBeInTheDocument()
    expect(screen.getAllByRole("button", { name: /^Close / })).toHaveLength(3)
  })

  it("numbers every tab the cap allows, and gives the one over it buttons instead", () => {
    // The cap counts pins, so the only way to a tenth tab is nine pins plus
    // the worktree being visited, which nothing may evict.
    for (const w of TEN.slice(0, 9)) {
      visitRecent(w.path)
      setRecentPinned(w.path, true)
    }
    visitRecent("/wt/n9")
    renderStrip(TEN, NO_CMUX, "/worktree/%2Fwt%2Fn9")
    expect(screen.getAllByRole("link", { name: /n\d/ })).toHaveLength(10)
    fireEvent.keyDown(window, { key: "Meta", metaKey: true })
    expect(screen.getByText("⌘1")).toBeInTheDocument()
    expect(screen.getByText("⌘9")).toBeInTheDocument()
    expect(screen.queryByText("⌘10")).not.toBeInTheDocument()
    // The tenth keeps its buttons in the same slot, so nothing shifts.
    expect(screen.getAllByRole("button", { name: /^Close / })).toHaveLength(1)
  })

  it("holds at the cap however many worktrees are visited", () => {
    for (const w of TEN) visitRecent(w.path)
    renderStrip(TEN)
    expect(screen.getAllByRole("link", { name: /n\d/ })).toHaveLength(RECENTS_CAP)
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
    renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fc")
    fireEvent.click(screen.getByRole("button", { name: "Clear recents" }))
    // Home's back link plus the two pins that survived.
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

  it("renders with a single entry when it is pinned", () => {
    visitRecent("/wt/a")
    setRecentPinned("/wt/a", true)
    renderStrip(ALL)
    expect(screen.getByRole("navigation")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Unpin a" })).toBeInTheDocument()
  })

  it("stays up when clearing leaves a single pin", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    setRecentPinned("/wt/a", true)
    renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fb")
    fireEvent.click(screen.getByRole("button", { name: "Clear recents" }))
    expect(screen.getByRole("navigation")).toBeInTheDocument()
    expect(screen.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual([
      "/",
      "/worktree/%2Fwt%2Fa",
    ])
    clearRecents()
  })

  it("still does not render for a lone pin whose worktree is gone", () => {
    setRecentPinned("/wt/gone", true)
    renderStrip(ALL)
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
  })
})

describe("RecentsStrip, against the pages below it", () => {
  it("sits above the pages' own app chrome, which would otherwise slide over it", () => {
    // The home page's header is opaque, `position: relative` and on
    // --mantine-z-index-app: below it, the strip is covered as the page
    // scrolls under a sticky header.
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    expect(screen.getByRole("navigation").style.zIndex).toBe("calc(var(--mantine-z-index-app) + 1)")
  })

  it("scrolls its entries sideways rather than pushing Clear recents off the edge", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    expect(screen.getByTestId("recents-entries").style.overflowX).toBe("auto")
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

/** Reads what the strip published, in a tree of its own so it outlives the strip. */
function Chrome() {
  const chrome = useRecentsStripChrome()
  return <div data-testid="chrome" data-shown={String(chrome.shown)} data-height={String(chrome.height)} />
}

/** As renderStrip, but the worktree query never answers. */
function renderPending(at = "/") {
  vi.spyOn(api, "cmux").mockResolvedValue(NO_CMUX)
  vi.spyOn(api, "worktrees").mockReturnValue(new Promise<WorktreeSummary[]>(() => {}))
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(["cmux"], NO_CMUX)
  const loc = memoryLocation({ path: at, record: true })
  return render(
    <MantineProvider>
      <QueryClientProvider client={qc}>
        <Router hook={loc.hook}>
          <RecentsStrip />
        </Router>
      </QueryClientProvider>
    </MantineProvider>,
  )
}

/**
 * Reads the published chrome in a LAYOUT effect. Layout effects run
 * child-first and in render order, so a sibling after the strip sees
 * everything the strip's own layout effects did — and nothing its passive
 * effects would do. That is the difference the browser paints.
 */
function LayoutProbe({ seen }: { seen: RecentsStripChrome[] }) {
  useLayoutEffect(() => {
    seen.push(recentsStripChrome())
  }, [seen])
  return null
}

describe("RecentsStrip, on small viewports", () => {
  it("does not render, however many tabs there are", () => {
    setViewport("narrow")
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    renderStrip(ALL)
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
  })

  it("does not render for a pin either", () => {
    setViewport("narrow")
    visitRecent("/wt/a")
    setRecentPinned("/wt/a", true)
    renderStrip(ALL)
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
    clearRecents()
  })

  it("holds no place while the worktree query is pending", () => {
    setViewport("narrow")
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderPending()
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
  })

  it("publishes a hidden strip, so the page carries the logo and back link", () => {
    setViewport("narrow")
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    render(<Chrome />)
    const el = screen.getByTestId("chrome")
    expect({ shown: el.dataset.shown, height: el.dataset.height }).toEqual({ shown: "false", height: "0" })
  })
})

describe("RecentsStrip, as chrome the pages below have to clear", () => {
  const chrome = () => {
    const el = screen.getByTestId("chrome")
    return { shown: el.dataset.shown, height: el.dataset.height }
  }
  const HIDDEN = { shown: "false", height: "0" }

  beforeEach(() => {
    setRecentsStripChrome({ shown: false, height: 0 })
    // jsdom has no layout, so the strip would measure 0 and nothing below it
    // could tell a published height from an unpublished one.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 400, bottom: 36, width: 400, height: 36, toJSON: () => ({}),
    })
  })

  it("publishes its measured height for the page below", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    render(<Chrome />)
    expect(chrome()).toEqual({ shown: "true", height: "36" })
  })

  it("publishes a hidden strip as soon as the hide rule turns off", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    render(<Chrome />)
    act(() => closeRecent("/wt/b"))
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
    expect(chrome()).toEqual(HIDDEN)
  })

  it("leaves nothing behind when it unmounts", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    const strip = renderStrip(ALL)
    render(<Chrome />)
    expect(chrome()).toEqual({ shown: "true", height: "36" })
    act(() => strip.unmount())
    expect(chrome()).toEqual(HIDDEN)
  })

  it("holds its place while the worktree query is still pending", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderPending()
    render(<Chrome />)
    // Laid out from the first paint, so the data landing does not shift the
    // page down — the entries are what appear, not the strip.
    expect(screen.getByRole("navigation")).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Worktrees" })).toBeInTheDocument()
    expect(chrome()).toEqual({ shown: "true", height: "36" })
  })

  it("publishes before the frame is painted, not after it", () => {
    // From a passive effect the browser paints a frame in which the strip is
    // on screen but the detail page still reads {shown:false, height:0}: it
    // draws a second back-chevron and sticks its header under this one.
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    const seen: RecentsStripChrome[] = []
    vi.spyOn(api, "cmux").mockResolvedValue(NO_CMUX)
    vi.spyOn(api, "worktrees").mockResolvedValue(ALL)
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(["worktrees"], ALL)
    qc.setQueryData(["cmux"], NO_CMUX)
    const loc = memoryLocation({ path: "/", record: true })
    render(
      <MantineProvider>
        <QueryClientProvider client={qc}>
          <Router hook={loc.hook}>
            <RecentsStrip />
            <LayoutProbe seen={seen} />
          </Router>
        </QueryClientProvider>
      </MantineProvider>,
    )
    expect(seen).toEqual([{ shown: true, height: 36 }])
  })

  it("holds it for visits only, never for pins alone", () => {
    // A pin outlives the worktree it names, so pins alone would flash a strip
    // on every cold load of a window that has visited nothing.
    setRecentPinned("/wt/a", true)
    setRecentPinned("/wt/b", true)
    renderPending()
    render(<Chrome />)
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument()
    expect(chrome()).toEqual(HIDDEN)
  })
})

describe("how an entry reads", () => {
  const IN_CMUX: CmuxResponse = {
    available: true,
    matches: { "/wt/a": [{ ref: "workspace:1", title: "the workspace", color: "#AD1457", selected: false }] },
  }

  it("heads an entry with its workspace and the worktree name beneath, as the detail page does", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL, IN_CMUX)
    const entry = screen.getByRole("link", { name: /the workspace/ })
    expect(within(entry).getByText("the workspace").tagName).toBe("H6")
    expect(within(entry).getByText("a")).toBeInTheDocument()
  })

  it("names an entry by its worktree alone outside cmux", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    // The glyph is aria-hidden, so the accessible name is the bare worktree
    // name; there is no workspace heading above it.
    const entry = screen.getByRole("link", { name: "a" })
    expect(within(entry).queryByRole("heading")).toBeNull()
    expect(within(entry).getByText("a")).toBeInTheDocument()
  })

  // The buttons are hidden by CSS at rest (`.recent-entry-actions` in
  // theme.css) so the names get the width; jsdom resolves no stylesheet, so
  // this pins the hook the rule hangs on, not the painted result.
  // A pin is state, not an action you have to go looking for: the strip
  // should say which entries are pinned without being hovered first. jsdom
  // resolves no stylesheet, so this pins the hook the rule hangs on.
  it("marks a pinned entry so its pin stays visible without hovering", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    setRecentPinned("/wt/a", true)
    renderStrip(ALL)
    const pinned = screen.getByRole("button", { name: "Unpin a" })
    expect(pinned.closest(".recent-entry-pin")).not.toBeNull()
    expect(pinned.closest(".recent-entry")).toHaveAttribute("data-pinned", "true")
    // The unpinned one carries neither, so the rule cannot catch it.
    const plain = screen.getByRole("button", { name: "Pin b" })
    expect(plain.closest(".recent-entry")).not.toHaveAttribute("data-pinned")
  })

  it("puts the pin and close buttons in the hover-revealed group", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    const close = screen.getByRole("button", { name: "Close a" })
    expect(close.closest(".recent-entry-actions")).not.toBeNull()
    expect(close.closest(".recent-entry")).not.toBeNull()
  })
})

describe("clicking a tab does not move it", () => {
  // The jarring case: you click the tab you aimed at and it slides left out
  // from under the pointer. The observer records the visit either way; only
  // the entry's PLACE is held, and only for a click in the bar.
  it("holds the clicked entry's place when the visit lands", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    renderStrip(ALL)
    fireEvent.click(screen.getByRole("link", { name: /a$/ }))
    // What useRecentsRouter does once the location changes.
    act(() => visitRecent("/wt/a"))
    expect(readRecents().map((e) => e.path)).toEqual(["/wt/c", "/wt/b", "/wt/a"])
  })

  it("still moves an entry to the left when it is reached any other way", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    visitRecent("/wt/c")
    renderStrip(ALL)
    act(() => visitRecent("/wt/a"))
    expect(readRecents().map((e) => e.path)).toEqual(["/wt/a", "/wt/c", "/wt/b"])
  })
})

// A page that says Esc's next step is to leave, the way WorktreeDetailPage
// does, so the strip's hint is driven by the real store rather than a stub.
function Leaving({ on }: { on: boolean }) {
  usePublishEscLeaves(on)
  return null
}

describe("the Esc hint beside Home", () => {
  // Esc on a worktree page does whatever is nearest to hand and only leaves
  // last; the hint sits beside whichever control is next. The strip has taken
  // the back-home link, so while it is showing the hint belongs here.

  it("shows it when the page says Esc will leave for the list", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    render(<Leaving on />)
    renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fa")
    const home = screen.getByRole("link", { name: "All worktrees" })
    expect(home.querySelector("kbd")?.textContent).toBe("Esc")
  })

  it("leaves it off when Esc would do something else first", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fa")
    expect(screen.getByRole("link", { name: "All worktrees" }).querySelector("kbd")).toBeNull()
  })
})

describe("the Home entry", () => {
  it("shows the logo at the size the detail header gave it", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fa")
    const img = screen.getByRole("link", { name: "All worktrees" }).querySelector("img")!
    expect(img.getAttribute("width")).toBe("36")
  })

  it("links back with a chevron while a worktree is open", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL, NO_CMUX, "/worktree/%2Fwt%2Fa")
    const home = screen.getByRole("link", { name: "All worktrees" })
    expect(home.querySelector("svg")).not.toBeNull()
  })

  // On the list itself there is nowhere to go back to, so the logo is the
  // page's own heading instead — the one the home header used to carry, which
  // steps aside so there is never a second copy.
  it("is the page's heading on the home page, with no link and no chevron", () => {
    visitRecent("/wt/a")
    visitRecent("/wt/b")
    renderStrip(ALL)
    expect(screen.queryByRole("link", { name: "All worktrees" })).not.toBeInTheDocument()
    const heading = screen.getByRole("heading", { name: "Worktrees" })
    expect(heading.querySelector("svg")).toBeNull()
    expect(heading.querySelector("img")!.getAttribute("width")).toBe("36")
  })
})
