import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { render, cleanup, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ResourceDTO, WorktreeSummary } from "../api/types"
import { WorktreeCard } from "./WorktreeCard"
import { api } from "../api/client"
import { setListeners } from "../lib/listenersStore"
import { SearchContext } from "./search/SearchContext"

const summary: WorktreeSummary = {
  path: "/wt/foo", repo: "odh", branch: "my-branch",
  on_disk: true, resource_count: 2, primary_count: 2, latest_event_ts: "",
  primary_by_type: { pr: 1, jira: 1 }, related_count: 0,
  focus_resources: [
    { type: "pr", id: "o/r#1", url: "https://github.com/o/r/pull/1", primary: true, title: "Fix the widget", state: "OPEN" },
    { type: "jira", id: "J-1", url: "https://jira/browse/J-1", primary: true, title: "Investigate flux", status: "In Progress" },
  ],
}

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MantineProvider>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </MantineProvider>,
  )
}

beforeEach(() => window.history.replaceState({}, "", "/"))
afterEach(cleanup)

describe("WorktreeCard", () => {
  it("shows the listening ports after Repo/Branch, only when there are some", () => {
    const l = (port: number, in_range: boolean) => ({ port, addresses: ["*"], pid: 1, process: "x", in_range })
    setListeners({ enabled: true, ports: { "/wt/foo": [l(4091, true), l(9000, false)] }, ranges: {} })
    const { unmount } = wrap(<WorktreeCard w={summary} />)
    expect(screen.getByText(/Listening on/).textContent).toBe("Listening on 4091, 9000")
    unmount()
    setListeners({ enabled: true, ports: {}, ranges: {} })
    wrap(<WorktreeCard w={summary} />)
    expect(screen.queryByText(/Listening on/)).not.toBeInTheDocument()
  })

  it("shows the notes as Markdown above the resources, links as plain text", () => {
    wrap(<WorktreeCard w={{ ...summary, notes: "**blocked** on [PR](https://example.com/pr)\n\n- [ ] rebase" }} />)
    const label = screen.getByText("Notes:")
    expect(screen.getByText("blocked")).toContainHTML("<strong>blocked</strong>")
    // The card is itself a link, so the notes' links must not nest inside it.
    expect(screen.getByText("PR").closest("a")?.getAttribute("data-card-link")).toBe("true")
    expect(screen.getByRole("checkbox")).toBeDisabled()
    const firstResource = screen.getByText("PR #1")
    expect(label.compareDocumentPosition(firstResource) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("shows no notes section without notes", () => {
    wrap(<WorktreeCard w={summary} />)
    expect(screen.queryByText("Notes:")).not.toBeInTheDocument()
  })

  it("shows the worktree name as the heading, with branch and repo as meta", () => {
    wrap(<WorktreeCard w={summary} />)
    // The heading is the worktree's own name (last path segment); the branch
    // moved to the dimmed meta line beneath it.
    expect(screen.getByRole("link", { name: /open worktree foo/i })).toBeInTheDocument()
    expect(screen.getByText(/my-branch/)).toBeInTheDocument()
    expect(screen.getByText(/odh/)).toBeInTheDocument()
  })

  it("shows the PR number on the one focus resource it lists in full", () => {
    wrap(<WorktreeCard w={summary} />)
    expect(screen.getByText("PR #1")).toBeInTheDocument()
    // The second focus resource is collapsed; its key is on its icon, not
    // on a type line of its own.
    expect(screen.queryByText("J-1")).toBeNull()
  })

  it("introduces each focus resource like its resource card: type line, then title", () => {
    wrap(<WorktreeCard w={{ ...summary, focus_resources: [
      { type: "jira", id: "J-1", url: "u", primary: true, title: "Investigate flux", status: "In Progress", issue_type: "Bug" } as ResourceDTO,
    ] }} />)
    const typeLine = document.querySelector("[data-resource-type-line]") as HTMLElement
    // Brand icon and colour-coded badge, then the key — the same first line
    // the worktree page's resource cards use.
    expect(typeLine.firstElementChild?.tagName.toLowerCase()).toBe("svg")
    expect(typeLine.textContent).toContain("Jira")
    expect(typeLine.textContent).toContain("Bug J-1")
    const title = screen.getByText("Investigate flux")
    expect(typeLine.contains(title)).toBe(false)
    expect(typeLine.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("shows a Jira issue's priority icon right after its key", () => {
    wrap(<WorktreeCard w={{ ...summary, focus_resources: [
      { type: "jira", id: "J-1", url: "u", primary: true, title: "Investigate flux", issue_type: "Bug",
        priority: "Major", priority_icon_url: "https://jira/major.svg" } as ResourceDTO,
    ] }} />)
    const typeLine = document.querySelector("[data-resource-type-line]") as HTMLElement
    const icon = screen.getByRole("img", { name: "Priority: Major" })
    expect(typeLine).toContainElement(icon)
    expect(screen.getByText("Bug J-1").compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("names a Slack thread's channel on its first line", () => {
    wrap(<WorktreeCard w={{ ...summary, focus_resources: [
      { type: "slack", id: "C1:1.1", url: "u", primary: true, title: "Deploy thread", channel_name: "ops" } as ResourceDTO,
    ] }} />)
    expect(screen.getByText("Thread in #ops")).toBeInTheDocument()
  })

  it("names the listed focus resource as plain content, never as its own link", () => {
    wrap(<WorktreeCard w={summary} />)
    // The card is one big target; small per-resource links made it fiddly to
    // hit, and picking a resource is one easy click away on the detail page.
    expect(screen.getByText(/Fix the widget/)).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: /Fix the widget/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText("open")).toBeInTheDocument()
  })

  it("is a single link covering the whole card", () => {
    wrap(<WorktreeCard w={summary} />)
    // Exactly one link: nothing nested inside it to compete for the click.
    const links = screen.getAllByRole("link")
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute("href")).toBe(`/worktree/${encodeURIComponent("/wt/foo")}`)
  })

  it("navigates to the worktree detail page when the card body is clicked", async () => {
    const user = userEvent.setup()
    wrap(<WorktreeCard w={summary} />)
    // Deliberately click a NON-link part of the card: the whole card is the
    // click target, not just the branch name.
    await user.click(screen.getByText(/odh/))
    expect(window.location.pathname).toBe(`/worktree/${encodeURIComponent("/wt/foo")}`)
  })

  it("navigates exactly once when the card is clicked", async () => {
    const user = userEvent.setup()
    wrap(<WorktreeCard w={summary} />)
    const before = window.history.length
    await user.click(screen.getByRole("link", { name: /open worktree foo/i }))
    expect(window.location.pathname).toBe(`/worktree/${encodeURIComponent("/wt/foo")}`)
    // One anchor, one handler: nothing nested can double-push history.
    expect(window.history.length - before).toBe(1)
  })

  it("navigates when the focused card is activated with the keyboard", async () => {
    const user = userEvent.setup()
    wrap(<WorktreeCard w={summary} />)
    // An <a href> is focusable and Enter-activates natively, so the card no
    // longer needs a hand-rolled keydown handler.
    screen.getByRole("link", { name: /open worktree foo/i }).focus()
    await user.keyboard("{Enter}")
    expect(window.location.pathname).toBe(`/worktree/${encodeURIComponent("/wt/foo")}`)
  })

  it("does not navigate when clickable is false", async () => {
    const user = userEvent.setup()
    wrap(<WorktreeCard w={summary} clickable={false} />)
    await user.click(screen.getByText(/my-branch/))
    await user.click(screen.getByText(/odh/))
    expect(window.location.pathname).toBe("/")
  })

  it("flags a worktree that is missing on disk", () => {
    wrap(<WorktreeCard w={{ ...summary, on_disk: false }} />)
    expect(screen.getByText("missing")).toBeInTheDocument()
  })

  it("renders without resource lines when there are no focus resources", () => {
    wrap(<WorktreeCard w={{ ...summary, focus_resources: [], primary_by_type: {}, primary_count: 0, resource_count: 0 }} />)
    // The heading is the worktree's own name (last path segment); the branch
    // moved to the dimmed meta line beneath it.
    expect(screen.getByRole("link", { name: /open worktree foo/i })).toBeInTheDocument()
    expect(screen.getByText(/my-branch/)).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: /Fix the widget/ })).not.toBeInTheDocument()
  })
})

describe("WorktreeCard interactive affordance", () => {
  it("marks a clickable card as interactive so it gets the clickable surface + hover", () => {
    const { container } = wrap(<WorktreeCard w={summary} />)
    expect(container.querySelector('[data-interactive="true"]')).toBeInTheDocument()
  })

  it("does not mark a non-clickable card as interactive", () => {
    const { container } = wrap(<WorktreeCard w={summary} clickable={false} />)
    expect(container.querySelector('[data-interactive="true"]')).not.toBeInTheDocument()
  })
})

describe("WorktreeCard card surface", () => {
  it("puts the hover affordance on the whole card, not just the inner content", () => {
    // Regression guard. When the cmux section was added it had to move out of
    // the card's anchor, and the affordance flag went with it — so the lighter
    // background and hover lit only the lower half of the card, with the cmux
    // strip left on the plain body colour. The card is one surface: the flag
    // belongs to the outermost element, and the anchor keeps only the focus
    // ring (data-card-link).
    const { container } = wrap(<WorktreeCard w={summary} />)

    const card = container.querySelector('[data-interactive="true"]')
    expect(card).not.toBeNull()

    const link = screen.getByRole("link", { name: /open worktree foo/i })
    // The flagged element must CONTAIN the link, never be it.
    expect(card).not.toBe(link)
    expect(card!.contains(link)).toBe(true)

    // And the cmux section, which sits outside the anchor, must still be
    // inside the flagged element — otherwise it misses the hover again.
    expect(card!.querySelector("[data-cmux-section]")).toBe(
      container.querySelector("[data-cmux-section]"),
    )
  })

  it("keeps a focus ring hook on the anchor itself", () => {
    // The ring belongs to the thing that takes focus, which is the link, not
    // the card. cards.css matches on this attribute.
    wrap(<WorktreeCard w={summary} />)
    expect(screen.getByRole("link", { name: /open worktree foo/i }))
      .toHaveAttribute("data-card-link", "true")
  })

  it("carries no affordance flag when not clickable", () => {
    const { container } = wrap(<WorktreeCard w={summary} clickable={false} />)
    expect(container.querySelector('[data-interactive="true"]')).toBeNull()
    expect(container.querySelector('[data-card-link="true"]')).toBeNull()
  })
})

describe("WorktreeCard title demotion inside cmux", () => {
  afterEach(() => vi.restoreAllMocks())

  it("keeps the worktree name as the heading when there is no cmux workspace", async () => {
    vi.spyOn(api, "cmux").mockResolvedValue({ available: true, matches: {} })
    wrap(<WorktreeCard w={summary} />)
    // The name's own span sits inside the title text, after the ⎇ glyph.
    const title = (await screen.findByText("foo")).parentElement!
    expect(getComputedStyle(title).fontWeight).toBe("700")
  })

  it("steps the worktree name down when a workspace is the headline", async () => {
    // The workspace name becomes the card's heading, so two bold headings
    // would compete. The worktree name becomes the subtitle instead.
    vi.spyOn(api, "cmux").mockResolvedValue({
      available: true,
      matches: { "/wt/foo": [{ ref: "workspace:1", title: "my workspace", selected: false }] },
    })
    wrap(<WorktreeCard w={summary} />)
    await screen.findByText("my workspace")
    const title = screen.getByText("foo").parentElement!
    expect(getComputedStyle(title).fontWeight).toBe("600")
  })
})

describe("WorktreeCard meta line", () => {
  it("shows repo and branch only — no counts, no worktree timestamp", () => {
    // The counts restated the resource list directly below, and the
    // worktree-level timestamp is not worth a line. Identity is the only
    // thing this line still carries.
    wrap(<WorktreeCard w={{ ...summary, latest_event_ts: "2026-08-31T10:00:00Z" }} />)

    expect(screen.getByText(/^Repo: odh · Branch: my-branch$/)).toBeInTheDocument()
    // No "1 PR, 1 issue" style roll-up anywhere on the card.
    expect(screen.queryByText(/\d+ PR/)).toBeNull()
    // And no worktree-level relative time.
    expect(screen.queryByText(/^\d+\w* ago$/)).toBeNull()
  })
})

describe("WorktreeCard collapsed resources", () => {
  const jira = (id: string): ResourceDTO =>
    ({ type: "jira", id, url: `https://jira/browse/${id}`, primary: false }) as ResourceDTO
  const thread = (id: string): ResourceDTO =>
    ({ type: "slack", id, url: "https://slack/x", primary: false }) as ResourceDTO

  it("shows only the first focus resource in full", () => {
    // A worktree with several focus resources used to own a tall card, which
    // is what the home page's list cannot afford. One in full, the rest as a
    // line of icons.
    wrap(<WorktreeCard w={summary} />)
    expect(screen.getByText("PR #1")).toBeInTheDocument()
    expect(screen.getByText(/Fix the widget/)).toBeInTheDocument()
    expect(screen.queryByText(/Investigate flux/)).toBeNull()
    expect(screen.getByText("+ 1 more focus")).toBeInTheDocument()
    // The collapsed one is still named, by its icon.
    expect(screen.getByRole("img", { name: "J-1" })).toBeInTheDocument()
  })

  it("collapses nothing with a single focus resource", () => {
    wrap(<WorktreeCard w={{ ...summary, focus_resources: [summary.focus_resources[0]] }} />)
    expect(screen.queryByText(/more focus/)).toBeNull()
  })

  it("shows both collapsed lines, the focuses before the related ones", () => {
    wrap(<WorktreeCard w={{
      ...summary,
      focus_resources: [...summary.focus_resources, jira("J-2")],
      related_count: 2,
      related_resources: [jira("J-9"), thread("C1:1.1")],
    }} />)
    const focuses = screen.getByText("+ 2 more focuses")
    const related = screen.getByText("+ 2 related")
    expect(focuses.compareDocumentPosition(related) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // One icon per resource in each row: the two collapsed focuses, then
    // the two related ones. (The listed resource's own status icon is on
    // its type line, not in a row.)
    const names = (noun: string) =>
      Array.from(document.querySelectorAll(`[data-collapsed-resource-row="${noun}"] [role="img"]`))
        .map((el) => el.getAttribute("aria-label"))
    expect(names("focus")).toEqual(["J-1", "J-2"])
    expect(names("related")).toEqual(["J-9", "C1:1.1"])
  })

  it("shows the related count without icons when the response predates related_resources", () => {
    // An older cached response carries the count but not the resources. The
    // count is still true, so the line stays — with nothing to hover.
    wrap(<WorktreeCard w={{ ...summary, related_count: 2, related_resources: undefined }} />)
    expect(screen.getByText("+ 2 related")).toBeInTheDocument()
    const row = document.querySelector('[data-collapsed-resource-row="related"]') as HTMLElement
    expect(row.querySelectorAll('[role="img"]')).toHaveLength(0)
  })

  it("says nothing about related resources when there are none", () => {
    wrap(<WorktreeCard w={{ ...summary, related_count: 0, related_resources: [] }} />)
    expect(screen.queryByText(/related/)).toBeNull()
  })

  it("lists every focus resource when the page asks it to", () => {
    // Unreads only rebuilds a card's focus list to the unread resources
    // alone — listing them is the whole point of that mode, so nothing is
    // collapsed there.
    wrap(<WorktreeCard w={summary} listAllFocus />)
    expect(screen.getByText(/Fix the widget/)).toBeInTheDocument()
    expect(screen.getByText(/Investigate flux/)).toBeInTheDocument()
    expect(screen.queryByText(/more focus/)).toBeNull()
  })

  it("is still a single link covering the whole card", () => {
    // The icons are hover targets, not links: the card stays one target.
    wrap(<WorktreeCard w={{
      ...summary,
      related_count: 1,
      related_resources: [jira("J-9")],
    }} />)
    expect(screen.getAllByRole("link")).toHaveLength(1)
  })
})

describe("WorktreeCard unread dot", () => {
  it("shows an unread dot on a focus resource with unread events", () => {
    wrap(<WorktreeCard w={{
      ...summary,
      focus_resources: [
        { type: "pr", id: "o/r#1", url: "u", primary: true, title: "Fix the widget", state: "OPEN", unread_count: 2 } as ResourceDTO,
      ],
    }} />)
    expect(screen.getByLabelText("unread")).toBeInTheDocument()
  })

  it("shows no unread dot when every focus resource is read", () => {
    wrap(<WorktreeCard w={{
      ...summary,
      focus_resources: [
        { type: "pr", id: "o/r#1", url: "u", primary: true, title: "Fix the widget", state: "OPEN" } as ResourceDTO,
      ],
    }} />)
    expect(screen.queryByLabelText("unread")).not.toBeInTheDocument()
  })
})

describe("unread accent", () => {
  const ACCENT = "5px solid var(--mantine-color-blue-5)"
  // The Paper wraps the link; the accent lives on it so it spans the cmux
  // strip too, which sits above the link.
  const card = () => screen.getByRole("link", { name: /open worktree foo/i }).closest(".mantine-Paper-root")

  const BOX = "2px solid var(--mantine-color-blue-5)"

  it("badges the worktree with its unread total", () => {
    wrap(<WorktreeCard w={{ ...summary, has_unread: true, unread_count: 4 }} />)
    expect(screen.getByText("4 unreads")).toBeInTheDocument()
  })

  it("badges an uncountable unread without claiming a number", () => {
    // A Slack thread is unread with no tally behind it.
    wrap(<WorktreeCard w={{ ...summary, has_unread: true, unread_count: 0 }} />)
    expect(screen.getByText("unread")).toBeInTheDocument()
  })

  it("shows no badge on a read worktree", () => {
    wrap(<WorktreeCard w={{ ...summary, has_unread: false, unread_count: 0 }} />)
    expect(screen.queryByText(/unread/)).toBeNull()
  })

  it("marks a worktree whose resources have unread activity", () => {
    wrap(<WorktreeCard w={{ ...summary, has_unread: true }} />)
    // All four sides, never `border` + `borderLeft`: the shorthand loses to
    // the side longhand and the box silently vanishes.
    expect(card()).toHaveStyle({
      borderTop: BOX, borderRight: BOX, borderBottom: BOX, borderLeft: ACCENT,
    })
  })

  it("leaves a fully read worktree unmarked", () => {
    wrap(<WorktreeCard w={{ ...summary, has_unread: false }} />)
    expect(card()).not.toHaveStyle({ borderLeft: ACCENT })
  })

  it("reads the server's aggregate, not the focus resources", () => {
    // Related resources are counted but never listed, so the flag has to come
    // from the server. A card with unread related resources and fully read
    // focus ones must still be marked.
    wrap(<WorktreeCard w={{ ...summary, has_unread: true, focus_resources: [] }} />)
    expect(card()).toHaveStyle({ borderLeft: ACCENT })
  })
})

describe("notification bells", () => {
  const [pr, jira] = summary.focus_resources
  it("one worktree bell when notify_all, and no resource bells", () => {
    wrap(<WorktreeCard w={{ ...summary, notify_all: true, focus_resources: [{ ...pr, notify: true }, jira] }} />)
    expect(screen.getAllByRole("img", { name: /Notifications on/ })).toHaveLength(1)
    expect(screen.getByRole("img", { name: "Notifications on for the whole worktree" })).toBeInTheDocument()
  })
  it("a bell per notifying resource otherwise", () => {
    wrap(<WorktreeCard w={{ ...summary, notify_all: false, focus_resources: [{ ...pr, notify: true }, jira] }} />)
    expect(screen.getAllByRole("img", { name: /Notifications on/ })).toHaveLength(1)
    expect(screen.getByRole("img", { name: "Notifications on" })).toBeInTheDocument()
  })
})

describe("WorktreeCard via-resource match line", () => {
  const related = { type: "jira", id: "J-9", url: "u", primary: false, title: "Zucchini audit" } as ResourceDTO
  const searched = (terms: string[], resources: ResourceDTO[]) =>
    wrap(
      <SearchContext.Provider value={{ terms, resourcesByPath: new Map([["/wt/foo", resources]]) }}>
        <WorktreeCard w={summary} />
      </SearchContext.Provider>,
    )

  it("shows no why line when a focus resource's visible title already holds the term", () => {
    searched(["widget"], summary.focus_resources)
    expect(screen.queryByTestId("match-why")).toBeNull()
    expect(document.querySelector("mark")?.textContent).toBe("widget")
  })

  it("keeps the line for a related resource", () => {
    searched(["zucchini"], [...summary.focus_resources, related])
    expect(screen.getByTestId("match-why")).toHaveTextContent("via J-9")
  })

  it("keeps the line for a match on a collapsed focus resource", () => {
    // Only the first focus resource is listed, so only its fields can be
    // highlighted. A match on any other one needs the why line to show at
    // all — the resource itself is behind an icon.
    searched(["flux"], summary.focus_resources)
    expect(screen.getByTestId("match-why")).toBeInTheDocument()
  })

  it("keeps the line for a hidden field on a focus resource", () => {
    const withAssignee = [{ ...summary.focus_resources[0], assignee: "Pat Kumquat" }, summary.focus_resources[1]]
    searched(["kumquat"], withAssignee)
    expect(screen.getByTestId("match-why")).toBeInTheDocument()
  })

  it("highlights the repo and branch line", () => {
    searched(["branch"], summary.focus_resources)
    expect(document.querySelector("mark")?.textContent).toBe("branch")
  })
})

describe("open task badge", () => {
  const badge = () => document.querySelector(".task-count-badge") as HTMLElement | null

  it("badges the worktree with its open task count", () => {
    wrap(<WorktreeCard w={{ ...summary, open_task_count: 3 }} />)
    expect(badge()).toHaveTextContent("3")
    expect(badge()).toHaveAttribute("title", "3 open tasks")
  })

  it("shows no task badge at zero or when the count is absent", () => {
    wrap(<WorktreeCard w={{ ...summary, open_task_count: 0 }} />)
    expect(badge()).toBeNull()
    cleanup()
    wrap(<WorktreeCard w={summary} />)
    expect(badge()).toBeNull()
  })

  it("sits beside the unread badge", () => {
    wrap(<WorktreeCard w={{ ...summary, has_unread: true, unread_count: 2, open_task_count: 1 }} />)
    expect(badge()).toHaveAttribute("title", "1 open task")
    expect(badge()?.parentElement).toBe(screen.getByText("2 unreads").closest(".mantine-Badge-root")?.parentElement)
  })
})
