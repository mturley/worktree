import { useEffect, useRef, useState } from "react"
import { Button, Group, Modal, Stack, Text } from "@mantine/core"
import { useLocation } from "wouter"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { api } from "../api/client"
import { emitCmuxFocus, lastCmuxFocus, onCmuxFocus } from "../lib/cmuxFocusBus"
import { hasUnsavedChanges } from "../lib/unsavedChanges"
import { worktreeName } from "../lib/homeWorktree"
import { WorktreeGlyph } from "./WorktreeGlyph"
import { useFollowCmux } from "../hooks/useFollowCmux"
import { useCmuxTwoWaySync } from "../hooks/useCmuxTwoWaySync"

const PREFIX = "/worktree/"

/**
 * How long, after two-way sync asks cmux to switch, focus events for any
 * other worktree are ignored (unless cmux confirms the switch first). cmux's
 * events arrive late: without this, a report of the workspace the tab just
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
  path: string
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
 * The guard goes up at once, before the lookup: a stale focus event during
 * that round trip would otherwise drag the tab back. Switches run one at a
 * time through `queue`, and each first checks the tab is still on `path`, so
 * a quick A → B → C sends only what is current when its turn comes and cmux
 * cannot finish on a worktree the user has already left.
 */
function selectWorkspaceFor(
  qc: QueryClient,
  path: string,
  guard: { current: Guard | null },
  queue: { current: Promise<void> },
): Promise<void> {
  const mine: Guard = { path, until: Date.now() + TWO_WAY_GUARD_MS }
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
 * Following is visible (the toolbar toggle, the banner) and being moved is one
 * click to undo, so guessing at intent from a navigation costs more than it
 * buys. The price: the next cmux switch moves the tab on from where the user
 * went, and asks first over unsaved edits, so that prompt fires more often.
 * This holds in plain browser tabs too, which have no strip to get back with.
 *
 * With "Two-way sync" on, the tab's own move to a worktree page also switches
 * cmux to that worktree's workspace, and a move anywhere else (the home page,
 * to pick the next worktree) leaves cmux alone. See TWO_WAY_GUARD_MS: it, and
 * the unsaved-edits prompt, are what stop a late cmux event dragging the tab
 * off where the user just went.
 *
 * A switch never pulls the tab out from under an open modal: it asks
 * instead, "Stop following cmux" or "Ignore this switch". Neither navigates,
 * so nothing here depends on modals closing when the page changes. An
 * ignored switch is not made later; the next one is handled afresh.
 */
export function CmuxFollower() {
  const [follow, setFollow] = useFollowCmux()
  const [twoWay] = useCmuxTwoWaySync()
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

  const go = (path: string) => {
    expectedRef.current = path
    navigateRef.current(`${PREFIX}${encodeURIComponent(path)}`)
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
        else if (Date.now() < guard.until) return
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
   * it was pointed; FollowingCmuxBanner's own check records cmux's position
   * without moving for that reason, and this keeps to it.
   *
   * It acts only on a position — workspace AND worktree — that CHANGED
   * since this window last heard one
   * (`lastCmuxFocus`, written by a live event, by turning following on, by
   * the banner's load-time check and by a catch-up that did act). A missed
   * switch is a change; the same workspace answered again is not, and acting
   * on it would be a loop rather than a catch-up: with two-way sync off (the
   * default) nothing this window does is ever told to cmux, so after the user
   * picks another worktree cmux still answers the one they left, and every
   * window focus — with no cmux switch at all — would drag them back to it.
   * A guard window would only postpone that; a change check ends it while
   * leaving a real switch working.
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
    prevLocation.current = location
    if (!changed) return
    const to = worktreeAt(location)
    const expected = expectedRef.current
    expectedRef.current = null
    if (!follow || (expected !== null && to === expected)) return
    if (twoWay && to !== null) void selectWorkspaceFor(qc, to, guardRef, queueRef)
  }, [location, follow, twoWay, qc])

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
