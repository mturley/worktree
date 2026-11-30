import { afterEach, describe, it, expect, vi } from "vitest"
import { render, cleanup, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { AllResourceDTO, ResourceDTO } from "../api/types"
import { CollapsedResourceRow } from "./CollapsedResourceRow"
import { api } from "../api/client"

const r = (type: string, id: string, extra: Partial<ResourceDTO> = {}): ResourceDTO =>
  ({ type, id, url: `https://x/${id}`, primary: false, ...extra }) as ResourceDTO

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MantineProvider>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </MantineProvider>,
  )
}

/** Every icon in the row, in document order, by its accessible name. */
const iconNames = () => screen.queryAllByRole("img").map((el) => el.getAttribute("aria-label"))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("CollapsedResourceRow", () => {
  it("labels the count and shows one icon per resource, in type order", () => {
    // One icon PER RESOURCE, not per type: four resources, four icons. The
    // order is the project's canonical one (pr, jira, slack), so a row reads
    // the same way whatever order the server happened to send.
    wrap(<CollapsedResourceRow
      noun="related"
      resources={[r("slack", "C1:1.1"), r("jira", "J-1"), r("jira", "J-2"), r("slack", "C2:2.2")]}
    />)
    expect(screen.getByText("+ 4 related")).toBeInTheDocument()
    expect(iconNames()).toEqual(["J-1", "J-2", "C1:1.1", "C2:2.2"])
  })

  it("names a Slack thread's icon by its channel when it has one", () => {
    wrap(<CollapsedResourceRow noun="related" resources={[r("slack", "C1:1.1", { channel_name: "ops" })]} />)
    expect(iconNames()).toEqual(["#ops"])
  })

  it("uses the singular for exactly one", () => {
    wrap(<CollapsedResourceRow noun="focus" resources={[r("pr", "o/r#1")]} />)
    expect(screen.getByText("+ 1 more focus")).toBeInTheDocument()
  })

  it("pluralises a focus as focuses", () => {
    wrap(<CollapsedResourceRow noun="focus" resources={[r("pr", "o/r#1"), r("jira", "J-1")]} />)
    expect(screen.getByText("+ 2 more focuses")).toBeInTheDocument()
  })

  it("renders nothing when there is nothing to collapse", () => {
    wrap(<CollapsedResourceRow noun="related" resources={[]} />)
    // No "+ 0" line, and no row at all — not even an empty one taking space.
    expect(screen.queryByText(/\+ /)).toBeNull()
    expect(document.querySelector("[data-collapsed-resource-row]")).toBeNull()
  })

  it("shows the count without icons when only a count is given", () => {
    // An older cached response has the related count but not the resources.
    // The count is still true, so the line stays; there is nothing to hover.
    wrap(<CollapsedResourceRow noun="related" resources={[]} count={2} />)
    expect(screen.getByText("+ 2 related")).toBeInTheDocument()
    expect(iconNames()).toEqual([])
  })

  it("gives a type it has never heard of an icon and a hover target", () => {
    wrap(<CollapsedResourceRow noun="related" resources={[r("gitlab", "g#7")]} />)
    expect(screen.getByText("+ 1 related")).toBeInTheDocument()
    expect(iconNames()).toEqual(["g#7"])
  })

  it("marks an icon whose resource has unread activity", () => {
    // The card's badge says SOMETHING is unread; the row has to say which
    // one, as the full resource lines it replaced did with their dots.
    wrap(<CollapsedResourceRow
      noun="related"
      resources={[r("jira", "J-1", { unread_count: 2 }), r("jira", "J-2")]}
    />)
    expect(screen.getByRole("img", { name: "J-1, unread" })).toBeInTheDocument()
    expect(screen.getByRole("img", { name: "J-2" })).toBeInTheDocument()
  })

  it("previews a resource on hover, as the task list does", async () => {
    const user = userEvent.setup()
    vi.spyOn(api, "allResources").mockResolvedValue([
      { type: "jira", id: "J-1", url: "u", primary: false, title: "Investigate flux", status: "In Progress",
        worktrees: [{ path: "/wt/foo", repo: "odh", branch: "b1" }] } as AllResourceDTO,
    ])
    wrap(<CollapsedResourceRow noun="related" resources={[r("jira", "J-1")]} />)
    await user.hover(screen.getByRole("img", { name: "J-1" }))
    expect(await screen.findByText("Investigate flux")).toBeInTheDocument()
  })

  it("says so when nothing follows the resource any more", async () => {
    const user = userEvent.setup()
    vi.spyOn(api, "allResources").mockResolvedValue([])
    wrap(<CollapsedResourceRow noun="related" resources={[r("jira", "J-1")]} />)
    await user.hover(screen.getByRole("img", { name: "J-1" }))
    expect(await screen.findByText(/no worktree follows it/)).toBeInTheDocument()
  })
})
