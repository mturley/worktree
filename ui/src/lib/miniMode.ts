import { useCallback, useMemo } from "react"
import { useBrowserLocation } from "wouter/use-browser-location"
import { hasMacBridge, postToMac } from "./macBridge"

/** The route the mac app loads. */
export const MINI_PATH = "/mini"

export function isMiniRoute(pathname: string = window.location.pathname): boolean {
  return pathname === MINI_PATH
}

/**
 * Opens a page of this server's full UI: through the macOS app when it hosts
 * the page, else in a new browser tab. A URL not on this server's origin never
 * goes to the app, which would render it in one of its own windows; it opens
 * in a new tab instead.
 */
export function openFullUi(url: string): void {
  const abs = new URL(url, window.location.origin)
  if (hasMacBridge() && abs.origin === window.location.origin) {
    postToMac({ type: "open", url: abs.href })
    return
  }
  window.open(abs.href, "_blank", "noopener")
}

/**
 * wouter's browser location for /mini: navigation that stays on /mini
 * (query changes, such as the task modal's ?task=) happens in place; anything
 * else leaves the mini view for the full UI, opened in the full UI.
 */
export function useMiniLocation(): ReturnType<typeof useBrowserLocation> {
  const [location, navigate] = useBrowserLocation()
  // Stable identity: consumers (the task modal) list navigate in hook deps.
  const navigateMini: typeof navigate = useCallback((to, options) => {
    const target = new URL(typeof to === "string" ? to : String(to), window.location.origin)
    if (target.pathname === MINI_PATH) {
      navigate(to, options)
      return
    }
    openFullUi(target.href)
  }, [navigate])
  return useMemo(() => [location, navigateMini], [location, navigateMini])
}
