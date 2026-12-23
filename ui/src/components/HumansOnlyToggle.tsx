import { Toggle } from "./Toggle"

/**
 * The activity feeds' "Humans only" switch; the value is useHumansOnly's.
 * `long` spells it out for the Filters dropdown, which has the room; the
 * in-tab-bar copies stay short.
 */
export function HumansOnlyToggle({ value, onChange, long }: { value: boolean; onChange: (v: boolean) => void; long?: boolean }) {
  return (
    <Toggle
      checked={value}
      onChange={(e) => onChange(e.currentTarget.checked)}
      label={long ? "Human activity only" : "Humans only"}
      tooltip="Hide events from bots and CI, leaving only what people said and did"
    />
  )
}
