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
  // The window-level "Follow cmux" state, for the toolbar's toggle. The page
  // owns it (sessionStorage, per document = per window), so the app's copy is
  // a view: reported on mount and on every change.
  | { type: "cmuxFollow"; available: boolean; following: boolean }
  // A cmux workspace switch just steered this window to another worktree. The
  // app brings the sending window to the front WITHOUT taking focus, unless
  // "Raise window on cmux sync" is off. Only a cmux-driven navigation sends
  // it: the page's own (which switches cmux the other way) does not, so the
  // window never rises under the user's own click. No payload — the path is
  // the page's business.
  | { type: "cmuxSteered" }

import type { NotificationMsg } from "../api/types"

/**
 * Questions the page puts to the app, answered through the reply handler
 * `worktreeAsk` (a WKScriptMessageHandlerWithReply). A WKWebView has no
 * Notification API, so the app shows and authorizes them instead.
 */
export type MacAsk =
  // Show the notification; replies true only when it was actually delivered.
  | { type: "notify"; msg: NotificationMsg }
  // Replies "granted" | "denied" | "default".
  | { type: "notifyPermission" }
  // Prompts if undecided; replies whether notifications are now authorized.
  | { type: "notifyRequest" }

interface MacHandler {
  postMessage: (m: unknown) => void
}

interface MacAskHandler {
  postMessage: (m: unknown) => Promise<unknown>
}

declare global {
  interface Window {
    webkit?: { messageHandlers?: { worktree?: MacHandler; worktreeAsk?: MacAskHandler } }
    // Installed by useMacNavigateHook while the full UI is mounted; the app
    // calls it to steer the window. True when it navigated.
    __worktreeNavigate?: (path: string) => boolean
    /** Set by useMacFollowBridge while mounted; the toolbar's toggle calls it. */
    __worktreeSetFollowCmux?: (on: boolean) => void
    // Installed by useSSE beside the notification listener; the app calls it
    // with the id of a notification it showed when the user clicks it.
    __worktreeNotificationClicked?: (id: string) => void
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

/**
 * Asks the macOS app something and resolves its reply. Resolves undefined,
 * never rejects, when there is no bridge, the app has no reply handler, or the
 * call fails: callers treat undefined as "the app could not answer".
 */
export async function askMac<T>(m: MacAsk): Promise<T | undefined> {
  const h = window.webkit?.messageHandlers?.worktreeAsk
  if (!h || typeof h.postMessage !== "function") return undefined
  try {
    return (await h.postMessage(m)) as T
  } catch {
    return undefined
  }
}
