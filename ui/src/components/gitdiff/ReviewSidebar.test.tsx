import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MantineProvider } from "@mantine/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { PRCommentsSummary, PRThread, ReviewCommentItem } from "../../api/types"
import { setReviewSidebarTab } from "../../hooks/useReviewSidebar"
import { SHOW_PR_COMMENTS_KEY } from "../../hooks/usePRComments"

const apiMock = vi.hoisted(() => ({
  clearReviewComments: vi.fn(),
  updateReviewComment: vi.fn(),
  deleteReviewComment: vi.fn(),
  prReviewDialog: vi.fn(),
}))
vi.mock("../../api/client", async (orig) => {
  const actual = await orig<typeof import("../../api/client")>()
  return { ...actual, api: { ...actual.api, ...apiMock } }
})

import { HttpError } from "../../api/client"
import { useDeletedDrafts } from "../../hooks/useReviewComments"
import { parseResourceKey } from "../../lib/resourceKey"
import { ReviewSidebar } from "./ReviewSidebar"

const item = (id: number, over: Partial<ReviewCommentItem> = {}): ReviewCommentItem => ({
  id,
  source: "draft",
  editable: true,
  file: `f${id}.ts`,
  side: "new",
  start_line: id,
  end_line: id,
  rev: "abc",
  base: "merge-base",
  base_ref: "main",
  snippet: [],
  body: `body ${id}`,
  version: 1,
  created_at: "",
  updated_at: "",
  prompt: { status: "current", start_line: id, end_line: id },
  view: { status: "shown", start_line: id, end_line: id },
  ...over,
})

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MantineProvider>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </MantineProvider>,
  )
}

const sidebar = (over: Partial<React.ComponentProps<typeof ReviewSidebar>> = {}) => (
  <ReviewSidebar path="/w" comments={[item(2), item(1)]} prompt="the prompt" onJump={() => {}} {...over} />
)

beforeEach(() => {
  // reset, not clear: vi.clearAllMocks() wipes call records but leaves any
  // UNCONSUMED *Once implementation queued, where it would be served to the
  // next test instead of that test's own stub.
  vi.resetAllMocks()
  setReviewSidebarTab("local")
  window.localStorage.removeItem(SHOW_PR_COMMENTS_KEY)
})
afterEach(cleanup)

describe("ReviewSidebar", () => {
  it("lists comments in the given order", () => {
    wrap(sidebar())
    const bodies = screen.getAllByText(/^body \d$/).map((e) => e.textContent)
    expect(bodies).toEqual(["body 2", "body 1"])
  })

  it("send opens the modal with the prompt and a copy button", async () => {
    wrap(sidebar())
    await userEvent.click(screen.getByRole("button", { name: "Copy comments for agent" }))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByRole("textbox")).toHaveValue("the prompt")
    expect(within(dialog).getByRole("textbox")).toHaveAttribute("readonly")
    expect(within(dialog).getByRole("button", { name: "Copy to clipboard" })).toBeInTheDocument()
  })

  it("clear asks for confirmation then clears", async () => {
    apiMock.clearReviewComments.mockResolvedValue(undefined)
    wrap(sidebar())
    await userEvent.click(screen.getByRole("button", { name: "Clear all" }))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("Delete all 2 review comments? This can't be undone.")).toBeInTheDocument()
    expect(apiMock.clearReviewComments).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole("button", { name: "Clear comments" }))
    await waitFor(() => expect(apiMock.clearReviewComments).toHaveBeenCalledWith("/w"))
  })

  it("disables jump for a comment outside the changes", () => {
    wrap(sidebar({ comments: [item(1, { view: { status: "outside_changes" } })] }))
    expect(screen.getByRole("button", { name: /^Jump to comment/ })).toBeDisabled()
  })

  it("lists a deleted-elsewhere draft after the live comments until dismissed", async () => {
    const { result } = renderHook(() => useDeletedDrafts("/w"))
    act(() => result.current.add({ comment: item(9), text: "typed text" }))
    wrap(sidebar({ comments: [item(1)] }))
    expect(screen.getByText("Deleted elsewhere")).toBeInTheDocument()
    const texts = screen.getAllByText(/^(body 1|typed text)$/).map((e) => e.textContent)
    expect(texts).toEqual(["body 1", "typed text"])
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }))
    expect(screen.queryByText("Deleted elsewhere")).not.toBeInTheDocument()
  })

  it("its cards record the list's view with a tombstone", async () => {
    apiMock.updateReviewComment.mockRejectedValueOnce(new HttpError("gone", 404))
    const drafts = renderHook(() => useDeletedDrafts("/w")).result
    wrap(sidebar({ comments: [item(1)], viewKey: "o..n" }))
    await userEvent.click(screen.getByRole("button", { name: "Edit comment" }))
    await userEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(drafts.current.drafts).toHaveLength(1))
    expect(drafts.current.drafts[0].view).toBe("o..n")
    act(() => drafts.current.dismiss(1))
  })
})

const summary = (over: Partial<PRCommentsSummary> = {}): PRCommentsSummary => ({
  state: "ok",
  pr: { id: "o/r#7", number: 7, url: "https://github.com/o/r/pull/7", title: "PR title" },
  open_threads: 3,
  unread_comments: 0,
  unread_ids: [],
  pending_comments: 0,
  ...over,
})
const thread = (id: string, over: Partial<PRThread> = {}): PRThread => ({
  id,
  resolved: false,
  outdated: false,
  file: "a.ts",
  side: "new",
  start_line: 1,
  end_line: 1,
  comments: [{ id: 1, author: "bob", body: `text ${id}`, created_at: "2026-01-01T00:00:00Z", url: "https://x", pending: false }],
  ...over,
})
const prSidebar = (s?: PRCommentsSummary, threads?: PRThread[]) =>
  sidebar({
    pr: {
      summary: s,
      threads: s && { state: s.state, branch: s.branch, message: s.message, pr: s.pr, threads: threads ?? [] },
      onJumpThread: () => {},
    },
  })

describe("ReviewSidebar tabs", () => {
  it("shows both tabs with counts and remembers the choice", async () => {
    wrap(prSidebar(summary()))
    expect(screen.getByRole("tab", { name: "Local comments (2)" })).toBeInTheDocument()
    await userEvent.click(screen.getByRole("tab", { name: "PR comments (3)" }))
    expect(window.sessionStorage.getItem("worktree.reviewSidebarTab")).toBe("pr")
    expect(screen.queryByRole("button", { name: "Copy comments for agent" })).not.toBeInTheDocument()
  })

  it("keeps the local tab content", () => {
    wrap(prSidebar(summary()))
    expect(screen.getByRole("button", { name: "Copy comments for agent" })).toBeInTheDocument()
  })

  it("explains a branch without a tracked PR", () => {
    setReviewSidebarTab("pr")
    wrap(prSidebar(summary({ state: "no_pr", branch: "x", pr: undefined })))
    expect(screen.getByText("No tracked PR for branch x")).toBeInTheDocument()
  })

  it("explains the watcher being off", () => {
    setReviewSidebarTab("pr")
    wrap(prSidebar(summary({ state: "off" })))
    expect(screen.getByText("The GitHub watcher is off, so PR comments aren't shown")).toBeInTheDocument()
  })

  it("explains a missing token and an error", () => {
    setReviewSidebarTab("pr")
    wrap(prSidebar(summary({ state: "no_token" })))
    expect(screen.getByText("No GitHub token is configured, so PR comments aren't shown")).toBeInTheDocument()
    cleanup()
    wrap(prSidebar(summary({ state: "error", message: "boom" })))
    expect(screen.getByText("Couldn't load PR comments: boom")).toBeInTheDocument()
  })

  it("shows loading while the summary is absent", () => {
    setReviewSidebarTab("pr")
    wrap(prSidebar(undefined))
    expect(screen.getByRole("status")).toBeInTheDocument()
  })

  it("toggles the show switch and lists open threads before resolved", async () => {
    setReviewSidebarTab("pr")
    wrap(prSidebar(summary(), [thread("r", { resolved: true }), thread("o")]))
    const sw = screen.getByRole("switch", { name: "Show in diff view" })
    await userEvent.click(sw)
    expect(window.localStorage.getItem(SHOW_PR_COMMENTS_KEY)).toBe("false")
    expect(screen.getByRole("link", { name: "PR #7" })).toBeInTheDocument()
    expect(screen.getByText("text o")).toBeInTheDocument()
    const order = screen.getAllByText(/text o|Resolved/).map((e) => e.textContent)
    expect(order[0]).toBe("text o")
  })
})

describe("ReviewSidebar pending PR review", () => {
  const SUBMIT = "Submit review to PR #7…"

  it("offers Submit beside Copy comments for agent with a PR, with its tooltip", async () => {
    apiMock.prReviewDialog.mockReturnValue(new Promise(() => {}))
    wrap(prSidebar(summary()))
    const button = screen.getByRole("button", { name: SUBMIT })
    expect(button).not.toHaveAttribute("aria-disabled", "true")
    await userEvent.hover(button)
    expect(
      await screen.findByText("Submit your pending review on PR #7, with a message and Comment, Approve or Request changes."),
    ).toBeInTheDocument()
    await userEvent.click(button)
    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(apiMock.prReviewDialog).toHaveBeenCalledWith("/w")
  })

  it("hides Submit without a PR", () => {
    wrap(prSidebar(summary({ state: "no_pr", branch: "x", pr: undefined })))
    expect(screen.getByRole("button", { name: "Copy comments for agent" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Submit review/ })).not.toBeInTheDocument()
    cleanup()
    wrap(prSidebar(undefined))
    expect(screen.queryByRole("button", { name: /Submit review/ })).not.toBeInTheDocument()
  })

  // As the server answers with the GitHub watcher off: the PR when it can be
  // told without GitHub, and no counts.
  const offSummary = (pr?: PRCommentsSummary["pr"]): PRCommentsSummary => ({
    state: "off",
    pr,
    open_threads: 0,
    unread_comments: 0,
    unread_ids: [],
    pending_comments: 0,
  })

  it("hides Submit while the watcher is off and the PR can't be told", () => {
    wrap(prSidebar(offSummary()))
    expect(screen.getByRole("button", { name: "Copy comments for agent" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Submit review/ })).not.toBeInTheDocument()
  })

  it("disables Submit with the reason while the watcher is off", async () => {
    wrap(prSidebar(offSummary(summary().pr)))
    const button = screen.getByRole("button", { name: SUBMIT })
    expect(button).toHaveAttribute("aria-disabled", "true")
    await userEvent.hover(button)
    expect(await screen.findByText("The GitHub watcher is off")).toBeInTheDocument()
    await userEvent.click(button)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("labels the PR tab and shows the notice with Submit while a review is pending", () => {
    setReviewSidebarTab("pr")
    wrap(prSidebar(summary({ pending_comments: 2 })))
    expect(screen.getByRole("tab", { name: "PR comments (3) · pending review" })).toBeInTheDocument()
    expect(screen.getByText("You have a pending review on PR #7 (2 comments)")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: SUBMIT })).toBeInTheDocument()
    expect(screen.queryByText(/is on an older commit/)).not.toBeInTheDocument()
  })

  it("has no pending label or notice without a pending review", () => {
    setReviewSidebarTab("pr")
    wrap(prSidebar(summary()))
    expect(screen.getByRole("tab", { name: "PR comments (3)" })).toBeInTheDocument()
    expect(screen.queryByText(/You have a pending review/)).not.toBeInTheDocument()
  })

  it("shows the stale pending review notice under the pending notice", () => {
    setReviewSidebarTab("pr")
    wrap(prSidebar(summary({ pending_comments: 1, stale_pending_commit: "abc1234" })))
    const pending = screen.getByText("You have a pending review on PR #7 (1 comment)")
    const stale = screen.getByText(
      "Your pending review on PR #7 is on an older commit (abc1234). Comments on newer code can't be added to it; submit it to start a new one.",
    )
    expect(pending.compareDocumentPosition(stale) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("a modified click on the PR link is left to the browser", async () => {
    setReviewSidebarTab("pr")
    window.history.pushState({}, "", "/worktree/x?diff&file=a.ts")
    wrap(prSidebar(summary()))
    const link = screen.getByRole("link", { name: "PR #7" })
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, metaKey: true })
    act(() => {
      link.dispatchEvent(click)
    })
    expect(click.defaultPrevented).toBe(false)
    expect(window.location.search).toBe("?diff&file=a.ts")
  })

  it("the PR link leaves the diff view for the PR's resource view in one navigation", async () => {
    setReviewSidebarTab("pr")
    window.history.pushState({}, "", "/worktree/x?diff&file=a.ts&tab=activity")
    const before = window.history.length
    wrap(prSidebar(summary()))
    const link = screen.getByRole("link", { name: "PR #7" })
    // A real link to the same place, for a middle or modified click.
    const href = new URL(link.getAttribute("href") ?? "", window.location.origin)
    expect(href.pathname).toBe("/worktree/x")
    expect([...href.searchParams.keys()]).toEqual(["resource"])
    expect(parseResourceKey(href.searchParams.get("resource"))).toEqual({ type: "pr", id: "o/r#7" })
    await userEvent.click(link)
    expect(window.location.pathname + window.location.search).toBe(href.pathname + href.search)
    const params = new URLSearchParams(window.location.search)
    expect(params.has("diff")).toBe(false)
    expect(params.has("file")).toBe(false)
    expect(params.has("tab")).toBe(false)
    expect(parseResourceKey(params.get("resource"))).toEqual({ type: "pr", id: "o/r#7" })
    expect(window.history.length).toBe(before + 1)
  })
})
