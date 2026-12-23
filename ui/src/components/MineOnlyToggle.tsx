import { Toggle } from "./Toggle"

/** The activity feeds' "My activity only" switch; the value is useMineOnly's. */
export function MineOnlyToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Toggle
      checked={value}
      onChange={(e) => onChange(e.currentTarget.checked)}
      label="My activity only"
      tooltip="Show only what you said and did yourself"
    />
  )
}

/**
 * Why a feed narrowed by both Unreads only and My activity only is empty, for
 * its SearchSummary: the user's own events never count as unread.
 */
export function mineUnreadNote(mineOnly: boolean, unreadOnly: boolean): string | undefined {
  return mineOnly && unreadOnly ? "Your own activity is never unread." : undefined
}
