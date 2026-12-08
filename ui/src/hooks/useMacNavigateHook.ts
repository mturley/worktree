import { useEffect } from "react"
import { useLocation } from "wouter"

/**
 * Lets the macOS app steer this window in place: while mounted it installs
 * `window.__worktreeNavigate(path)`, which returns true when it navigated.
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
export function useMacNavigateHook(): void {
  const [, navigate] = useLocation()
  useEffect(() => {
    window.__worktreeNavigate = (path: string): boolean => {
      navigate(path)
      return true
    }
    return () => {
      delete window.__worktreeNavigate
    }
  }, [navigate])
}
