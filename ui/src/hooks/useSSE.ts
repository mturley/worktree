import { useEffect } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { api } from "../api/client"
import type {
  CmuxFocusMsg, Job, JobState, JobStep, JobStepStatus, ListenersSnapshot, NotificationMsg,
} from "../api/types"
import { isMiniRoute } from "../lib/miniMode"
import { TAB_ID } from "../lib/tabId"
import { emitCmuxFocus } from "../lib/cmuxFocusBus"
import { setListeners } from "../lib/listenersStore"
import { setChecks } from "../lib/checksStore"
import { applyJob, isFinished, setJobs } from "../lib/jobsStore"
import { clickNotification, openNotificationTarget, showBrowserNotification } from "../lib/browserNotify"
import { pageHidden, streamsPauseWhenHidden } from "../lib/backgroundStreams"
import { TASK_ACTIVITY_STALE_MS } from "./useTaskDetail"

/**
 * The stream URL names this tab and where it is, so the server can register
 * it for notifications in the same request that opens the stream.
 */
export function streamUrl(): string {
  // The menu bar view is not a browser tab: without `tab` the server never
  // registers it for notifications (internal/webui/stream.go).
  // It also shows no listening ports, so it opts out of that event.
  if (isMiniRoute()) return "/api/stream?listeners=0"
  const params = new URLSearchParams({
    tab: TAB_ID,
    route: window.location.pathname,
    visible: document.visibilityState === "visible" ? "1" : "0",
  })
  return `/api/stream?${params.toString()}`
}

const isPlainObject = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v)

function isListenersSnapshot(v: unknown): v is ListenersSnapshot {
  if (!isPlainObject(v)) return false
  const o = v as Record<string, unknown>
  return typeof o.enabled === "boolean" && isPlainObject(o.ports) && isPlainObject(o.ranges)
}

const JOB_STATES: readonly JobState[] = ["running", "needs_answer", "succeeded", "failed", "interrupted"]
const STEP_STATUSES: readonly JobStepStatus[] =
  ["pending", "running", "done", "skipped", "failed", "needs_force"]

function isJobStep(v: unknown): v is JobStep {
  if (!isPlainObject(v)) return false
  const o = v as Record<string, unknown>
  return (
    typeof o.key === "string" &&
    typeof o.label === "string" &&
    typeof o.status === "string" &&
    (STEP_STATUSES as readonly string[]).includes(o.status)
  )
}

// A kind this build has no name for is still a valid job: its toast renders
// it, and the modal host simply opens nothing for it. Rejecting it would mean
// a newer server's jobs vanishing from an older tab altogether.
function isJob(v: unknown): v is Job {
  if (!isPlainObject(v)) return false
  const o = v as Record<string, unknown>
  return (
    typeof o.id === "string" &&
    typeof o.kind === "string" &&
    typeof o.title === "string" &&
    typeof o.target === "string" &&
    typeof o.state === "string" &&
    (JOB_STATES as readonly string[]).includes(o.state) &&
    Array.isArray(o.steps) &&
    o.steps.every(isJobStep) &&
    typeof o.created_at === "string"
  )
}

export function useSSE() {
  const qc = useQueryClient()
  useEffect(() => {
    let es: EventSource | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    // Over plain HTTP a hidden tab gives its connection back; see
    // streamsPauseWhenHidden.
    const pauses = streamsPauseWhenHidden()
    const refreshEvents = () => {
      qc.invalidateQueries({ queryKey: ["timeline"] })
      qc.invalidateQueries({ queryKey: ["worktrees"] })
      // Prefix key: matches every ["resources", path]. Resource cards show
      // cached watcher state (PR/Jira status, thread reply counts), which
      // an incoming event has usually just changed — without this they
      // stay stale until a remount forces a refetch.
      qc.invalidateQueries({ queryKey: ["resources"] })
      // Task changes arrive as their own event, but one missed while hidden
      // is only recovered here.
      refreshTasks()
    }
    // Prefix keys: every scope's lists, the activity feeds (task events ride
    // in them), plus the open-task and unread counts that ride on worktree
    // summaries and resource DTOs.
    const refreshTasks = () => {
      qc.invalidateQueries({ queryKey: ["tasks"], predicate: (q) => q.queryKey[1] !== "activity" })
      refreshActivity()
      qc.invalidateQueries({ queryKey: ["timeline"] })
      qc.invalidateQueries({ queryKey: ["worktrees"] })
      qc.invalidateQueries({ queryKey: ["resources"] })
    }
    // A task's activity feed reads up to 200 events per linked resource, so
    // a burst of stream events must not refetch it once each. A feed fetched
    // within the last TASK_ACTIVITY_STALE_MS is left alone, and refreshed
    // once when that window ends; any other is refreshed now. (Its staleTime
    // alone can't do this: invalidateQueries refetches fresh queries too.)
    let activityTimer: ReturnType<typeof setTimeout> | null = null
    const refreshActivity = () => {
      const now = Date.now()
      const fresh = qc
        .getQueryCache()
        .findAll({ queryKey: ["tasks", "activity"] })
        .filter((q) => now - q.state.dataUpdatedAt < TASK_ACTIVITY_STALE_MS)
      qc.invalidateQueries({ queryKey: ["tasks", "activity"], predicate: (q) => !fresh.includes(q) })
      if (fresh.length > 0 && activityTimer === null) {
        const newest = Math.max(...fresh.map((q) => q.state.dataUpdatedAt))
        activityTimer = setTimeout(() => {
          activityTimer = null
          refreshActivity()
        }, newest + TASK_ACTIVITY_STALE_MS - now)
      }
    }
    const disconnect = () => {
      es?.close()
      es = null
      if (timer) clearTimeout(timer)
      timer = null
      if (activityTimer) clearTimeout(activityTimer)
      activityTimer = null
    }
    const connect = () => {
      es = new EventSource(streamUrl())
      es.addEventListener("events_new", refreshEvents)
      es.addEventListener("tasks_changed", refreshTasks)
      // Notes written elsewhere (the cmux description pass, the CLI): the
      // notes editor and the home cards refetch.
      es.addEventListener("notes_changed", () => {
        qc.invalidateQueries({ queryKey: ["worktree-notes"] })
        qc.invalidateQueries({ queryKey: ["worktrees"] })
      })
      // A worktree's kubeconfig changed on disk: its detail card's
      // Kubeconfig section reads it from worktree-info.
      // The heartbeat says when the server last checked ports and
      // kubeconfigs, for those sections' "checked … ago".
      es.addEventListener("heartbeat", (e) => {
        let msg: unknown
        try {
          msg = JSON.parse((e as MessageEvent).data)
        } catch {
          return
        }
        if (typeof msg !== "object" || msg === null) return
        const m = msg as Record<string, unknown>
        setChecks({
          listeners: typeof m.listeners_checked_at === "string" ? m.listeners_checked_at : undefined,
          kubeconfig: typeof m.kubeconfig_checked_at === "string" ? m.kubeconfig_checked_at : undefined,
        })
      })
      es.addEventListener("kubeconfig_changed", () => {
        qc.invalidateQueries({ queryKey: ["worktree-info"] })
      })
      // The server picked this tab to show a notification. Ack either way:
      // shown:false (no permission, no API) sends it on to the next tab at
      // once instead of after the server's timeout.
      es.addEventListener("notification", (e) => {
        let msg: NotificationMsg
        try {
          msg = JSON.parse((e as MessageEvent).data)
        } catch {
          return
        }
        void showBrowserNotification(msg, () => openNotificationTarget(msg))
          .then((shown) => api.tabAck({ tab: TAB_ID, notification_id: msg.id, shown }))
          .catch(() => {})
      })
      // Every tab hears these; CmuxFollower acts on them only in a tab
      // following cmux focus.
      es.addEventListener("cmux_focus", (e) => {
        let msg: CmuxFocusMsg
        try {
          msg = JSON.parse((e as MessageEvent).data)
        } catch {
          return
        }
        // The Switch cmux button reads "Current" from this listing.
        qc.invalidateQueries({ queryKey: ["cmux"] })
        emitCmuxFocus(msg)
      })
      es.addEventListener("listeners_changed", (e) => {
        let snap: unknown
        try {
          snap = JSON.parse((e as MessageEvent).data)
        } catch {
          return
        }
        if (isListenersSnapshot(snap)) setListeners(snap)
      })
      // Everything the server holds, once per (re)connect: replaces what
      // this tab has. One job it cannot read is dropped on its own — losing
      // the whole snapshot over it would hide every other job too.
      es.addEventListener("jobs", (e) => {
        let msg: unknown
        try {
          msg = JSON.parse((e as MessageEvent).data)
        } catch {
          return
        }
        if (!isPlainObject(msg)) return
        const list = (msg as Record<string, unknown>).jobs
        if (!Array.isArray(list)) return
        setJobs(list.filter(isJob))
      })
      es.addEventListener("job", (e) => {
        let msg: unknown
        try {
          msg = JSON.parse((e as MessageEvent).data)
        } catch {
          return
        }
        if (!isJob(msg)) return
        applyJob(msg)
        if (isFinished(msg)) {
          // A finished create or delete has changed the worktree list and,
          // through its cmux workspace, what cmux shows. A delete also takes
          // the worktree's resources, its timeline entries and its tasks'
          // link to it with it — all of which some other tab, or a toast on
          // this one, may be looking at right now.
          qc.invalidateQueries({ queryKey: ["worktrees"] })
          qc.invalidateQueries({ queryKey: ["cmux"] })
          qc.invalidateQueries({ queryKey: ["tasks"], predicate: (q) => q.queryKey[1] !== "activity" })
          qc.invalidateQueries({ queryKey: ["resources"] })
          qc.invalidateQueries({ queryKey: ["timeline"] })
        }
      })
      es.onerror = () => {
        es?.close()
        es = null
        // A stream error can mean the session was revoked on another
        // device. Re-check it: if it's gone, useSession flips to
        // unauthenticated and the login screen shows instead of a tab that
        // looks alive but can't reach anything.
        qc.invalidateQueries({ queryKey: ["session"] })
        timer = setTimeout(() => {
          timer = null
          if (!(pauses && pageHidden())) connect()
    // The mac app calls this when a notification it showed is clicked.
    window.__worktreeNotificationClicked = clickNotification
        }, 3000)
      }
    }
    const onVisibility = () => {
      if (pageHidden()) {
        disconnect()
        return
      }
      if (es) return
      disconnect()
      // Whatever arrived while this tab had no stream never reached it.
      refreshEvents()
      qc.invalidateQueries({ queryKey: ["cmux"] })
      connect()
    }
    if (!(pauses && pageHidden())) connect()
    // The mac app calls this when a notification it showed is clicked.
    window.__worktreeNotificationClicked = clickNotification
    if (pauses) document.addEventListener("visibilitychange", onVisibility)
    return () => {
      if (pauses) document.removeEventListener("visibilitychange", onVisibility)
      if (window.__worktreeNotificationClicked === clickNotification) delete window.__worktreeNotificationClicked
      disconnect()
    }
  }, [qc])
}
