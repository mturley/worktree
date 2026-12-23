import { useEffect, useRef, useState } from "react"
import { Button, Group, Modal, Stack, Text } from "@mantine/core"
import { useLocation } from "wouter"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { api } from "../api/client"
import { emitCmuxFocus, lastCmuxFocus, onCmuxFocus, recordCmuxFocus } from "../lib/cmuxFocusBus"
import { hasUnsavedChanges } from "../lib/unsavedChanges"
import { postToMac } from "../lib/macBridge"
import { worktreeName } from "../lib/homeWorktree"
import { WorktreeGlyph } from "./WorktreeGlyph"
import { useFollowCmux } from "../hooks/useFollowCmux"

const PREFIX = "/worktree/"

/**
 * How long, after this tab asks cmux to switch, a report naming a worktree
 * it has just left is ignored (unless cmux confirms the switch first).
 * cmux's events arrive late: without this, a report of the workspace the tab
 * left would drag it straight back.
 */
export const TWO_WAY_GUARD_MS = 2000

/**
 * How long a catch-up check suppresses the next one. Regaining focus often
 * fires `focus` and `visibilitychange` together, and both mean the same
 * thing; one request per wake is enough.
 */
export const CATCH_UP_DEBOUNCE_MS = 1000

interface Guard {
  /** The worktree this tab is switching cmux to. */
  path: string
  /**
   * The worktrees it has left while switches were in flight — the ones a
   * stale report can still name. A quick A → B → C → D leaves three, and
   * cmux's late report of any of them must not pull the tab back.
   */
  left: Set<string>
  until: number
}

/**
 * Switches cmux to `path`'s workspace, unless it has none or cmux already
 * shows one of them.
 *
 * It asks for cmux's state FRESH rather than taking the shared query's cached
 * answer. That cache is 30s stale at worst, and both the facts read from it
 * go off within that window: `selected` says where cmux is *now*, so a stale
 * yes skipped the switch whenever cmux had moved on since — common once the
 * recents strip makes it easy to go back to a worktree you were just in — and
 * a workspace opened in the last 30s is not in the snapshot at all, which
 * looked identical to the worktree having no workspace. Both failed the same
 * silent way: the page moved and cmux stayed put. The cost is one local
 * request per two-way navigation, and `fetchQuery` still folds concurrent
 * callers into one.
 *
 * The guard goes up at once, before the lookup: while the switch is in
 * flight cmux still reports the workspace it is leaving, and acting on that
 * would drag the tab straight back where it came from. It carries the
 * worktrees this tab has just left, and ignores a report naming one of
 * those alone — a genuine switch somewhere else during those two seconds
 * still moves the tab. Suppressing every event in the window instead lost
 * real switches, and stickily: the bus records what the listener ignored,
 * so the catch-up's change check saw nothing to do afterwards either.
 *
 * Not covered, deliberately: a stale report of a workspace this tab was
 * never on (cmux sitting somewhere else entirely when the navigation
 * happened). The tab bounces there and comes back when the switch lands.
 * That is a corner; losing real switches was not.
 *
 * Switches run one at a time through `queue`, and each first checks the tab
 * is still on `path`, so a quick A → B → C sends only what is current when
 * its turn comes and cmux cannot finish on a worktree the user has already
 * left.
 */
function selectWorkspaceFor(
  qc: QueryClient,
  path: string,
  from: string | null,
  guard: { current: Guard | null },
  queue: { current: Promise<void> },
): Promise<void> {
  // Carried from a guard still in force, so a burst of navigations guards
  // every worktree it passed through, not only the last one.
  const held = guard.current
  const left = new Set(held && Date.now() < held.until ? held.left : [])
  if (from !== null) left.add(from)
  const mine: Guard = { path, left, until: Date.now() + TWO_WAY_GUARD_MS }
  guard.current = mine
  // Only drop the guard this call set: a newer navigation owns it otherwise.
  const release = () => { if (guard.current === mine) guard.current = null }

  const run = async () => {
    let matches
    try {
      const cmux = await qc.fetchQuery({ queryKey: ["cmux"], queryFn: () => api.cmux(), staleTime: 0 })
      matches = cmux.available ? cmux.matches?.[path] ?? [] : []
    } catch {
      release()
      return
    }
    const stillHere = worktreeAt(window.location.pathname) === path
    if (!stillHere || matches.length === 0 || matches.some((ws) => ws.selected)) {
      release()
      return
    }
    // The window counts from the request, not from when it was queued.
    mine.until = Date.now() + TWO_WAY_GUARD_MS
    try {
      const res = await api.cmuxSelect(matches[0].ref)
      if (!res.ok) release()
      else void qc.invalidateQueries({ queryKey: ["cmux"] })
    } catch {
      release()
    }
  }
  const next = queue.current.then(run)
  queue.current = next
  return next
}

/** The worktree path a location shows, or null off the worktree pages. */
export function worktreeAt(location: string): string | null {
  if (!location.startsWith(PREFIX)) return null
  try {
    return decodeURIComponent(location.slice(PREFIX.length))
  } catch {
    return null
  }
}

/**
 * Marks a prompt of ours (this one, and MacSteerPrompt) so it never counts as
 * "a modal open", and the two can never see each other.
 */
export const PROMPT_ATTR = "data-cmux-follow-prompt"

/**
 * Whether any modal is open, other than the follower's own prompt. Every
 * Mantine Modal and Drawer marks its content `aria-modal="true"` while
 * mounted; popovers, menus and tooltips do not, so they never count. Nested
 * modals are just more of them: "none open" means all of them closed.
 */
export function modalOpen(): boolean {
  for (const el of document.querySelectorAll('[aria-modal="true"]')) {
    if (!el.closest(`[${PROMPT_ATTR}]`)) return true
  }
  return false
}

interface Pending {
  path: string
  /** Asked because a modal is open, rather than over unsaved edits. */
  modal: boolean
}

/**
 * Moves a tab with "Follow cmux" on to the worktree cmux just switched
 * to. Rendered once, inside the Router, on every page.
 *
 * Unsaved edits are never dropped silently: the tab asks first, and staying
 * turns following off — otherwise the very next switch would ask again.
 *
 * The user's own navigation (the back link, browser back, the recents strip,
 * a notification, a link to another worktree) does not turn following off.
 * Syncing is visible (the header's icon, the mac window's toolbar) and being
 * moved is one
 * click to undo, so guessing at intent from a navigation costs more than it
 * buys. The price: the next cmux switch moves the tab on from where the user
 * went, and asks first over unsaved edits, so that prompt fires more often.
 * This holds in plain browser tabs too, which have no strip to get back with.
 *
 * Syncing is two-way, always: the tab's own move to a worktree page also
 * switches cmux to that worktree's workspace, and a move anywhere else (the
 * home page, to pick the next worktree) leaves cmux alone. One-way following
 * was a setting of its own once and turned out not to be worth it. See
 * TWO_WAY_GUARD_MS: it, and the unsaved-edits prompt, are what stop a late
 * cmux event dragging the tab off where the user just went.
 *
 * A switch never pulls the tab out from under an open modal: it asks
 * instead, "Stop following cmux" or "Ignore this switch". Neither navigates,
 * so nothing here depends on modals closing when the page changes. An
 * ignored switch is not made later; the next one is handled afresh.
 */
export function CmuxFollower() {
  const [follow, setFollow] = useFollowCmux()
  const qc = useQueryClient()
  const guardRef = useRef<Guard | null>(null)
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const [location, navigate] = useLocation()
  // The worktree a focus change wants to open while the prompt is up; the
  // latest change wins.
  const [pending, setPending] = useState<Pending | null>(null)
  // The Router's navigate is a fresh function each render; a ref keeps the
  // focus subscription from being torn down and rebuilt on every one.
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  // The worktree this component is navigating to, so the location change it
  // causes is not mistaken for the user leaving the page.
  const expectedRef = useRef<string | null>(null)
  const prevLocation = useRef(location)

  /**
   * Moves this tab to `path` because cmux went there.
   *
   * The mac app is told, so a synced window can come forward from under
   * other windows (it raises without taking focus: the switch came from the
   * terminal, and the typing belongs there). Telling it from HERE is what
   * keeps that to cmux-driven moves only: `go` is called from the focus
   * listener and from the prompt's "Discard and follow", both of them cmux
   * switches, while the user's own navigation reaches cmux through the
   * location effect below, which never calls `go`. A no-op outside the app.
   */
  const go = (path: string) => {
    expectedRef.current = path
    navigateRef.current(`${PREFIX}${encodeURIComponent(path)}`)
    postToMac({ type: "cmuxSteered" })
  }

  useEffect(() => {
    if (!follow) {
      setPending(null)
      return
    }
    return onCmuxFocus((msg) => {
      // A workspace with no worktree in it: nowhere to go, so stay put.
      if (!msg.path) return
      const guard = guardRef.current
      if (guard) {
        if (msg.path === guard.path) guardRef.current = null
        else if (Date.now() < guard.until && guard.left.has(msg.path)) return
        else guardRef.current = null
      }
      if (worktreeAt(window.location.pathname) === msg.path) {
        // Already here (e.g. the page's own "Switch cmux" button).
        setPending(null)
        return
      }
      if (modalOpen()) {
        setPending({ path: msg.path, modal: true })
        return
      }
      if (hasUnsavedChanges()) {
        setPending({ path: msg.path, modal: false })
        return
      }
      go(msg.path)
    })
  }, [follow])

  /*
   * A page loaded already syncing has heard nothing: the bus is per-document
   * and starts empty. Ask cmux once and RECORD the answer without moving —
   * `recordCmuxFocus`, not `emitCmuxFocus`, so no listener acts on it.
   *
   * Both halves matter. Not moving, because a deep link was pointed
   * somewhere on purpose and a load is no reason to drag it off. Recording,
   * because the catch-up below acts only on a position that CHANGED, and
   * with nothing to compare against the first window focus would move the
   * tab — exactly the yank this avoids, one event later.
   */
  useEffect(() => {
    if (!follow || lastCmuxFocus() !== null) return
    api.cmuxFocused().then(
      // A live message that arrived meanwhile is newer: keep it.
      (msg) => { if (lastCmuxFocus() === null) recordCmuxFocus(msg) },
      () => {},
    )
  }, [follow])

  /*
   * Catches up on a switch missed while this window was away. A sleeping
   * browser tab and an unfocused window both hear no cmux_focus event, so
   * following could sit silently on the wrong worktree until the next switch.
   * On regaining focus it asks cmux where it is and feeds the answer in as an
   * ordinary focus message, so every rule a live event gets applies here too:
   * the two-way guard window, the no-op when already there, and the prompts
   * over unsaved edits or an open modal.
   *
   * Deliberately not on mount. A page loaded already following has missed
   * everything, but moving it on load would yank a deep link away from where
   * it was pointed; the load-time check above records cmux's position
   * without moving for that reason, and this keeps to it.
   *
   * It acts only on a position — workspace AND worktree — that CHANGED
   * since this window last heard one (`lastCmuxFocus`, written by a live
   * event, by turning syncing on, by the load-time check above and by a
   * catch-up that did act). A missed switch is a change; the same workspace
   * answered again is not, and acting on it would be a loop rather than a
   * catch-up: every window focus would drag the tab back to where cmux has
   * been sitting all along, with no switch and no prompt, for ever.
   *
   * Syncing is two-way now, so the tab's own move usually tells cmux and the
   * two do not drift. Usually, not always — a worktree with no workspace is
   * nothing to switch cmux to, and a refused switch leaves it where it was.
   * Then cmux still answers the worktree the user left, and without this
   * check that answer would keep pulling them back to it.
   */
  useEffect(() => {
    if (!follow) return
    let checkedAt = 0
    const catchUp = () => {
      if (document.visibilityState !== "visible") return
      const now = Date.now()
      if (now - checkedAt < CATCH_UP_DEBOUNCE_MS) return
      checkedAt = now
      api.cmuxFocused().then((msg) => {
        // An empty message is how the server reports a failed cmux lookup as
        // well as "no workspace", so emitting it would overwrite a recorded
        // workspace name — and with it the banner's yellow no-worktree state —
        // on every focus. A workspace with no worktree still names itself, so
        // gating on the id keeps that case and drops only the non-answers.
        // Also guards a null body, which the listener would throw on.
        if (!msg?.workspace_id) return
        // The whole position, not the id alone: a workspace keeps its id
        // while the worktree it matches changes under it, and that is a
        // switch to catch up on. Only the identical answer is the loop.
        const heard = lastCmuxFocus()
        if (heard?.workspace_id === msg.workspace_id && heard.path === msg.path) return
        emitCmuxFocus(msg)
      }, () => {})
    }
    window.addEventListener("focus", catchUp)
    document.addEventListener("visibilitychange", catchUp)
    return () => {
      window.removeEventListener("focus", catchUp)
      document.removeEventListener("visibilitychange", catchUp)
    }
  }, [follow])

  useEffect(() => {
    const changed = prevLocation.current !== location
    const from = worktreeAt(prevLocation.current)
    prevLocation.current = location
    if (!changed) return
    const to = worktreeAt(location)
    const expected = expectedRef.current
    expectedRef.current = null
    if (!follow || (expected !== null && to === expected)) return
    // Two-way, always: opening a worktree here switches cmux to its
    // workspace, as switching there opens the worktree here.
    if (to !== null) void selectWorkspaceFor(qc, to, from, guardRef, queueRef)
  }, [location, follow, qc])

  // Navigating some other way while the prompt is up answers it.
  useEffect(() => {
    if (pending !== null && worktreeAt(location) === pending.path) setPending(null)
  }, [location, pending])

  const target = pending && <b><WorktreeGlyph /><span>{worktreeName(pending.path)}</span></b>
  const stop = () => {
    setPending(null)
    setFollow(false)
  }

  return (
    <Modal
      opened={pending !== null}
      onClose={() => {}}
      title={pending?.modal ? "A modal is open" : "Unsaved changes"}
      centered
      // A choice is required: dismissing would leave following on, and the
      // next switch would only ask again.
      withCloseButton={false}
      closeOnClickOutside={false}
      closeOnEscape={false}
      // Above any modal the page has open: that is often where the unsaved
      // edits are, and its overlay would otherwise swallow these buttons.
      zIndex={1000}
      {...{ [PROMPT_ATTR]: true }}
    >
      {pending?.modal ? (
        <Stack gap="md">
          <Text size="sm">
            cmux switched to {target}, but a modal is open here, so this tab stayed put.
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={stop}>Stop following cmux</Button>
            <Button onClick={() => setPending(null)}>Ignore this switch</Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="md">
          <Text size="sm">
            cmux switched to {target}, but this page has unsaved
            changes. Following cmux will discard them.
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={stop}>Stay and stop following</Button>
            <Button
              color="red"
              onClick={() => {
                const to = pending?.path
                setPending(null)
                if (to) go(to)
              }}
            >
              Discard and follow
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  )
}
