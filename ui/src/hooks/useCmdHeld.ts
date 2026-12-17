import { useEffect, useState } from "react"

/**
 * Whether the Cmd key is down right now, for chrome that offers its
 * shortcuts while it is held (the recents strip's tab numbers).
 *
 * Read from `metaKey` on every key event rather than tracking the Meta key
 * itself, so a Cmd pressed before this mounted, or held through other
 * keystrokes, still counts — the keyup of Cmd reports `metaKey: false`, which
 * is what ends it.
 *
 * Cmd+Tab away never delivers that keyup, which would strand the hint on
 * screen for ever, so a blurred window or a hidden document ends it too.
 * Nothing starts it but a real key event, so coming back needs a fresh press.
 *
 * `enabled` is for a caller that is not showing anything anyway: no listener
 * at all then, rather than a listener setting state nothing reads.
 */
export function useCmdHeld(enabled = true): boolean {
  const [held, setHeld] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setHeld(false)
      return
    }
    const fromEvent = (e: KeyboardEvent) => setHeld(e.metaKey)
    const clear = () => setHeld(false)
    window.addEventListener("keydown", fromEvent)
    window.addEventListener("keyup", fromEvent)
    window.addEventListener("blur", clear)
    document.addEventListener("visibilitychange", clear)
    return () => {
      window.removeEventListener("keydown", fromEvent)
      window.removeEventListener("keyup", fromEvent)
      window.removeEventListener("blur", clear)
      document.removeEventListener("visibilitychange", clear)
    }
  }, [enabled])

  return held
}
