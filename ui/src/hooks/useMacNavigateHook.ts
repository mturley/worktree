import { useEffect, useRef, useState } from "react"
import { useLocation } from "wouter"
import { hasUnsavedChanges } from "../lib/unsavedChanges"
import { HOME_PARAM } from "../lib/homeWorktree"
import { modalOpen } from "../components/CmuxFollower"

/** A steer held back, waiting for the user to answer the prompt. */
export interface SteerPending {
  path: string
  reason: "unsaved" | "modal"
}

export interface MacNavigate {
  pending: SteerPending | null
  /** Answer "Go anyway": navigate to the held steer. */
  go: () => void
  /** Answer "Stay here": drop the held steer. */
  stay: () => void
}

/**
 * The place a URL points at, for "is the window already there": path, query
 * and hash, with `home` dropped and the remaining parameters sorted.
 *
 * `home` is dropped because the router's navigate appends it to every target
 * (see withHomeParam), so the live URL carries one a steer path never has.
 * Sorting makes parameter order irrelevant. Repeated parameters survive as
 * repeated entries.
 */
function destination(url: string): string {
  const u = new URL(url, window.location.origin)
  u.searchParams.delete(HOME_PARAM)
  u.searchParams.sort()
  return u.pathname + u.search + u.hash
}

function sameDestination(a: string, b: string): boolean {
  return destination(a) === destination(b)
}

/**
 * Lets the macOS app steer this window in place: while mounted it installs
 * `window.__worktreeNavigate(path)`. It returns true when the window is at
 * `path` afterwards (it navigated, or was already there) and false when it
 * prompted instead; the caller renders the returned state with MacSteerPrompt.
 *
 * A steer to another page unmounts the current one, and the worktree route is
 * keyed on path, so edits there would vanish silently. Like CmuxFollower it
 * asks first when there are unsaved changes or a modal is open. A declined
 * steer is dropped, never applied later: it answered a click that is long
 * gone. Declining touches no setting, unlike CmuxFollower's prompt.
 *
 * Steering to where the window already is does nothing and returns true: it
 * would only push a duplicate history entry, and nothing is lost by staying.
 *
 * It goes through the router's navigate (a pushState), never a reload. A reload
 * would tear down the React app and its /api/stream connection on every steer,
 * and a pushState entry lands in WebKit's own back-forward list, so the
 * window's Back and Forward cover steers and ordinary clicks alike. It must be
 * mounted inside the Router so the navigate is useHomeLocation's, which keeps
 * the `home=` param.
 *
 * The property is deleted, not neutered, on unmount: the app probes for its
 * presence to tell a page that can be steered from one that cannot.
 */
export function useMacNavigateHook(): MacNavigate {
  const [location, navigate] = useLocation()
  const [pending, setPending] = useState<SteerPending | null>(null)
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const pendingRef = useRef(pending)
  pendingRef.current = pending

  useEffect(() => {
    const fn = (path: string): boolean => {
      if (sameDestination(path, window.location.href)) {
        setPending(null)
        return true
      }
      if (modalOpen()) {
        setPending({ path, reason: "modal" })
        return false
      }
      if (hasUnsavedChanges()) {
        setPending({ path, reason: "unsaved" })
        return false
      }
      setPending(null)
      navigateRef.current(path)
      return true
    }
    window.__worktreeNavigate = fn
    return () => {
      // A newer mount may have installed its own already.
      if (window.__worktreeNavigate === fn) delete window.__worktreeNavigate
    }
  }, [])

  // Moving some other way while the prompt is up answers it: stay.
  useEffect(() => {
    setPending(null)
  }, [location])

  return {
    pending,
    go: () => {
      const p = pendingRef.current
      setPending(null)
      if (p) navigateRef.current(p.path)
    },
    stay: () => setPending(null),
  }
}
