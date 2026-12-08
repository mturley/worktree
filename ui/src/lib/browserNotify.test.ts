import { afterEach, describe, expect, it, vi } from "vitest"
import {
  NOTIFICATION_CLICK_MAX, NOTIFICATION_CLICK_TTL_MS, clickNotification, notificationHref, openNotificationTarget,
  showBrowserNotification,
} from "./browserNotify"
import type { NotificationMsg } from "../api/types"
import { parseResourceKey, resourceParam } from "./resourceKey"

/** The resource fragment for msg's PR, as the app writes it. */
const PR3 = resourceParam({ type: "pr", id: "o/r#3" })

const msg: NotificationMsg = {
  id: "n1", title: "PR #3: Fix", subtitle: "wt-a", body: "approved", worktree_path: "/w/wt-a",
  resource_type: "pr", resource_id: "o/r#3", tag: "worktree:/w/wt-a|pr:o/r#3",
}

class FakeNotification {
  static permission: NotificationPermission = "granted"
  static instances: FakeNotification[] = []
  onclick: (() => void) | null = null
  close = vi.fn()
  constructor(public title: string, public opts: NotificationOptions) {
    FakeNotification.instances.push(this)
  }
}

const go = (url: string) => window.history.replaceState({}, "", url)

afterEach(() => {
  vi.unstubAllGlobals()
  FakeNotification.instances = []
})

describe("notificationHref", () => {
  it("targets the worktree page with the resource selected", () => {
    expect(notificationHref(msg)).toBe(`/worktree/%2Fw%2Fwt-a?${PR3}`)
  })
  it("targets the home page for a summary spanning worktrees", () => {
    expect(notificationHref({ ...msg, worktree_path: "", resource_type: "", resource_id: "" })).toBe("/")
  })
  it("opens the task modal over the worktree for a task notification", () => {
    expect(notificationHref({ ...msg, resource_type: "task", resource_id: "12" })).toBe("/worktree/%2Fw%2Fwt-a?task=12")
  })
  it("opens the task modal over the home page for an untargeted task notification", () => {
    expect(notificationHref({ ...msg, worktree_path: "", resource_type: "task", resource_id: "12" })).toBe("/?task=12")
  })
  it("targets the bare worktree page for a worktree-wide notification", () => {
    expect(notificationHref({ ...msg, resource_type: "", resource_id: "" })).toBe("/worktree/%2Fw%2Fwt-a")
  })
})

describe("openNotificationTarget", () => {
  const taskMsg: NotificationMsg = { ...msg, resource_type: "task", resource_id: "12" }
  const here = () => window.location.pathname + window.location.search
  afterEach(() => go("/"))

  it("opens a task over the selected resource, keeping the selection", () => {
    go(`/worktree/%2Fw%2Fwt-a?${PR3}`)
    openNotificationTarget(taskMsg)
    const url = new URL(window.location.href)
    expect(url.pathname).toBe("/worktree/%2Fw%2Fwt-a")
    expect(url.searchParams.get("task")).toBe("12")
    expect(parseResourceKey(url.searchParams.get("resource"))).toEqual({ type: "pr", id: "o/r#3" })
  })

  it("selects a resource without closing the task modal that is open", () => {
    go("/worktree/%2Fw%2Fwt-a?task=12")
    openNotificationTarget(msg)
    const url = new URL(window.location.href)
    expect(parseResourceKey(url.searchParams.get("resource"))).toEqual({ type: "pr", id: "o/r#3" })
    expect(url.searchParams.get("task")).toBe("12")
  })

  it("stays put when the target is already showing, whatever else is", () => {
    go(`/worktree/%2Fw%2Fwt-a?${PR3}&task=4`)
    const before = here()
    const len = window.history.length
    openNotificationTarget(msg)
    expect(here()).toBe(before)
    expect(window.history.length).toBe(len)
  })

  it("goes to the target plainly from another worktree", () => {
    go("/worktree/%2Fw%2Fwt-b?resource=jira:J-1")
    openNotificationTarget(taskMsg)
    expect(here()).toBe("/worktree/%2Fw%2Fwt-a?task=12")
  })

  const wide = { ...msg, resource_type: "", resource_id: "" }

  it("shows the bare worktree for a worktree-wide notification, clearing the selection", () => {
    go(`/worktree/%2Fw%2Fwt-a?${PR3}`)
    openNotificationTarget(wide)
    expect(here()).toBe("/worktree/%2Fw%2Fwt-a")
  })

  it("closes an open task modal for a worktree-wide notification", () => {
    go("/worktree/%2Fw%2Fwt-a?task=12")
    openNotificationTarget(wide)
    expect(here()).toBe("/worktree/%2Fw%2Fwt-a")
  })

  it("stays put for a worktree-wide notification on the bare worktree", () => {
    go("/worktree/%2Fw%2Fwt-a")
    const len = window.history.length
    openNotificationTarget(wide)
    expect(here()).toBe("/worktree/%2Fw%2Fwt-a")
    expect(window.history.length).toBe(len)
  })
})

describe("showBrowserNotification", () => {
  it("shows a Notification in a browser and resolves true, running onClick", async () => {
    vi.stubGlobal("Notification", FakeNotification)
    // jsdom has no window.focus; the click handler calls it.
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {})
    const onClick = vi.fn()
    expect(await showBrowserNotification(msg, onClick)).toBe(true)
    const n = FakeNotification.instances[0]
    expect(n.title).toBe("PR #3: Fix")
    expect(n.opts.body).toBe("wt-a\napproved")
    expect(n.opts.tag).toBe(msg.tag)
    n.onclick!()
    expect(focus).toHaveBeenCalled()
    expect(onClick).toHaveBeenCalled()
    expect(n.close).toHaveBeenCalled()
    focus.mockRestore()
  })
  it("resolves false in a browser with permission denied", async () => {
    FakeNotification.permission = "denied"
    vi.stubGlobal("Notification", FakeNotification)
    expect(await showBrowserNotification(msg, () => {})).toBe(false)
    FakeNotification.permission = "granted"
  })
  it("resolves false without the API", async () => {
    vi.stubGlobal("Notification", undefined)
    expect(await showBrowserNotification(msg, () => {})).toBe(false)
  })

  describe("under the mac app", () => {
    const bridge = (ask: (m: unknown) => Promise<unknown>) => {
      vi.stubGlobal("webkit", { messageHandlers: { worktree: { postMessage: vi.fn() }, worktreeAsk: { postMessage: ask } } })
    }
    afterEach(() => vi.useRealTimers())

    it("asks the app, resolves what it replies, and never touches Notification", async () => {
      vi.stubGlobal("Notification", FakeNotification)
      const ask = vi.fn(async () => true)
      bridge(ask)
      expect(await showBrowserNotification(msg, () => {})).toBe(true)
      expect(ask).toHaveBeenCalledWith({ type: "notify", msg })
      expect(FakeNotification.instances).toHaveLength(0)
      ask.mockResolvedValue(false)
      expect(await showBrowserNotification(msg, () => {})).toBe(false)
    })

    it("resolves false when the bridge reply rejects, so the server tries another tab", async () => {
      bridge(async () => { throw new Error("no handler") })
      expect(await showBrowserNotification(msg, () => {})).toBe(false)
    })

    it("resolves false when the app replies with anything but true", async () => {
      bridge(async () => "yes")
      expect(await showBrowserNotification(msg, () => {})).toBe(false)
    })

    it("resolves false when the app has no reply handler yet", async () => {
      vi.stubGlobal("webkit", { messageHandlers: { worktree: { postMessage: vi.fn() } } })
      expect(await showBrowserNotification(msg, () => {})).toBe(false)
    })

    it("records the message so a later click can open its target", async () => {
      go("/")
      bridge(async () => true)
      await showBrowserNotification(msg, () => {})
      clickNotification("n1")
      expect(window.location.pathname).toBe("/worktree/%2Fw%2Fwt-a")
      go("/")
    })

    it("does not record a message the app did not show", async () => {
      go("/")
      bridge(async () => false)
      await showBrowserNotification({ ...msg, id: "n2" }, () => {})
      clickNotification("n2")
      expect(window.location.pathname).toBe("/")
    })

    it("ignores a click for an unknown id", () => {
      go("/")
      expect(() => clickNotification("nope")).not.toThrow()
      expect(window.location.pathname).toBe("/")
    })

    it("forgets a message after its lifetime, so a late click does nothing", async () => {
      vi.useFakeTimers()
      go("/")
      bridge(async () => true)
      await showBrowserNotification({ ...msg, id: "n3" }, () => {})
      vi.advanceTimersByTime(NOTIFICATION_CLICK_TTL_MS + 1)
      clickNotification("n3")
      expect(window.location.pathname).toBe("/")
    })

    it("keeps only the most recent messages", async () => {
      go("/")
      bridge(async () => true)
      for (let i = 0; i < NOTIFICATION_CLICK_MAX + 1; i++) await showBrowserNotification({ ...msg, id: `m${i}` }, () => {})
      clickNotification("m0")
      expect(window.location.pathname).toBe("/")
      clickNotification(`m${NOTIFICATION_CLICK_MAX}`)
      expect(window.location.pathname).toBe("/worktree/%2Fw%2Fwt-a")
      go("/")
    })
  })
})
