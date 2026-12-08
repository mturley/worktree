import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react"
import type { CredService } from "../../api/types"
import { useRawSearch } from "../../hooks/useRawSearch"
import { SettingsModal } from "../SettingsModal"

/** Where to open the Settings modal: a top-level tab and, for Connected Services, a service. */
export interface SettingsTarget {
  tab: "general" | "connected" | "notifications" | "ui-access" | "devices"
  service?: CredService
}

const SETTINGS_TABS: SettingsTarget["tab"][] = ["general", "connected", "notifications", "ui-access", "devices"]

const Ctx = createContext<((target?: SettingsTarget) => void) | null>(null)

/**
 * The app's one Settings modal, openable from anywhere — the home page's
 * cog, or a "Re-enable it in Settings" link on a worktree page — at a
 * given tab.
 */
export function SettingsProvider({ children }: { children: ReactNode }) {
  const [opened, setOpened] = useState(false)
  const [target, setTarget] = useState<SettingsTarget | undefined>()
  const open = useCallback((t?: SettingsTarget) => {
    setTarget(t)
    setOpened(true)
  }, [])
  const close = useCallback(() => setOpened(false), [])
  const value = useMemo(() => open, [open])
  const search = useRawSearch()
  // A ?settings deep link (from the mac app's Settings menu item) opens the
  // modal, then drops the param so a reload does not reopen it. It is keyed
  // on the live location, because the mac app steers an already-open window
  // with an in-page navigation: stripping the param changes the search too,
  // which re-runs this with no param (a no-op), and a later arrival fires again.
  useEffect(() => {
    const params = new URLSearchParams(search)
    if (!params.has("settings")) return
    const tab = params.get("settings") as SettingsTarget["tab"] | ""
    open(tab && SETTINGS_TABS.includes(tab) ? { tab } : undefined)
    params.delete("settings")
    const rest = params.toString()
    window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? "?" + rest : "") + window.location.hash)
  }, [open, search])
  return (
    <Ctx.Provider value={value}>
      {children}
      <SettingsModal opened={opened} onClose={close} target={target} />
    </Ctx.Provider>
  )
}

/** Opens Settings at a tab; null outside a SettingsProvider (some tests). */
export function useOpenSettings() {
  return useContext(Ctx)
}
