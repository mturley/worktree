import { navigate } from "wouter/use-browser-location"
import type { NotificationMsg } from "../api/types"
import { resourceParam } from "./resourceKey"
import { withHomeParam } from "./homeWorktree"
import { askMac, hasMacBridge } from "./macBridge"

/** Where clicking a notification goes: the worktree, with the resource selected. */
export function notificationHref(msg: NotificationMsg): string {
  // A burst summary spanning several worktrees has no one worktree to open.
  // An untargeted task notification (an Unblocked one for a task in no
  // worktree's scope) opens the task modal over the home page.
  if (!msg.worktree_path) return msg.resource_type === "task" ? `/?task=${encodeURIComponent(msg.resource_id)}` : "/"
  const base = `/worktree/${encodeURIComponent(msg.worktree_path)}`
  if (!msg.resource_type) return base
  // A task notification opens the task modal over its worktree.
  if (msg.resource_type === "task") return `${base}?task=${encodeURIComponent(msg.resource_id)}`
  return `${base}?${resourceParam({ type: msg.resource_type, id: msg.resource_id })}`
}

/** How long, and how many, shown notifications stay clickable through the app. */
export const NOTIFICATION_CLICK_TTL_MS = 60 * 60 * 1000
export const NOTIFICATION_CLICK_MAX = 100

/** Messages the app showed, by id, so its click callback can find the target. */
const shownByApp = new Map<string, { msg: NotificationMsg; at: number }>()

function remember(msg: NotificationMsg): void {
  const now = Date.now()
  for (const [id, e] of shownByApp) if (now - e.at > NOTIFICATION_CLICK_TTL_MS) shownByApp.delete(id)
  shownByApp.delete(msg.id)
  shownByApp.set(msg.id, { msg, at: now })
  // Map iterates in insertion order: the oldest go first.
  for (const id of shownByApp.keys()) {
    if (shownByApp.size <= NOTIFICATION_CLICK_MAX) break
    shownByApp.delete(id)
  }
}

/**
 * The app calls this (via window.__worktreeNotificationClicked) when the user
 * clicks a notification it showed. An unknown or expired id does nothing.
 */
export function clickNotification(id: string): void {
  const e = shownByApp.get(id)
  if (!e || Date.now() - e.at > NOTIFICATION_CLICK_TTL_MS) {
    shownByApp.delete(id)
    return
  }
  openNotificationTarget(e.msg)
}

/**
 * Shows msg as a notification: through the mac app when it hosts the page (a
 * WKWebView has no Notification API), else as a browser notification. False
 * when it could not be shown (no API, permission not granted, the app
 * declined or could not answer); the caller acks that so the server tries
 * another tab. True means it was delivered.
 */
export async function showBrowserNotification(msg: NotificationMsg, onClick: () => void): Promise<boolean> {
  if (hasMacBridge()) {
    const shown = (await askMac<boolean>({ type: "notify", msg })) === true
    if (shown) remember(msg)
    return shown
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return false
  const n = new Notification(msg.title, {
    body: [msg.subtitle, msg.body].filter(Boolean).join("\n"),
    tag: msg.tag,
    icon: "/favicon.svg",
  })
  n.onclick = () => {
    window.focus()
    onClick()
    n.close()
  }
  return true
}

/**
 * Brings the notification's worktree/resource/task up in this tab, unless it
 * already is.
 *
 * On the target's own worktree page, only the ONE param the target sets
 * (`resource` or `task`) is compared and written; the other is kept as it
 * is. A resource notification must not close an open task modal, and a task
 * notification opens its modal over the selected resource rather than
 * dropping the selection. A worktree-wide notification sets neither: it
 * goes to the bare worktree, clearing both, unless both are already absent.
 */
export function openNotificationTarget(msg: NotificationMsg): void {
  const href = notificationHref(msg)
  const target = new URL(href, window.location.origin)
  const here = new URL(window.location.href)
  if (here.pathname !== target.pathname) {
    navigate(withHomeParam(href))
    return
  }
  const key = ["task", "resource"].find((k) => target.searchParams.has(k))
  if (!key) {
    // A worktree-wide summary ("N resources have new events") means "show
    // this worktree's activity": clear any selection and open task, unless
    // there is neither to clear.
    if (here.searchParams.has("resource") || here.searchParams.has("task")) navigate(withHomeParam(href))
    return
  }
  const value = target.searchParams.get(key) ?? ""
  if (here.searchParams.get(key) === value) return
  here.searchParams.set(key, value)
  navigate(withHomeParam(here.pathname + here.search + here.hash))
}
