export type MacMessage =
  | { type: "unread"; unread: boolean; count: number }
  | { type: "open"; url: string }
  | { type: "ready" }
  | { type: "login" }
  | { type: "unreachable" }
  // Which mode is showing, each with its own dropdown size, and whether a task
  // is open, which widens the dropdown (see useMacDropdownView).
  | { type: "view"; view: "collapsed" | "expanded"; taskOpen: boolean }
  // Esc with nothing else to do: close the dropdown, if the app's setting allows (see MiniPage).
  | { type: "close" }

interface MacHandler {
  postMessage: (m: unknown) => void
}

declare global {
  interface Window {
    webkit?: { messageHandlers?: { worktree?: MacHandler } }
    // Installed by useMacNavigateHook while the full UI is mounted; the app
    // calls it to steer the window. True when it navigated.
    __worktreeNavigate?: (path: string) => boolean
  }
}

function handler(): MacHandler | undefined {
  const h = window.webkit?.messageHandlers?.worktree
  return h && typeof h.postMessage === "function" ? h : undefined
}

/** Whether the page is hosted by the mac app. */
export function hasMacBridge(): boolean {
  return handler() !== undefined
}

/** Tells the macOS app something. A no-op in a browser; never throws. */
export function postToMac(m: MacMessage): void {
  try {
    handler()?.postMessage(m)
  } catch {
    // The host going away mid-call is not the page's problem.
  }
}
