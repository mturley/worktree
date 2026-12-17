/**
 * A closed Select just wide enough for the option it shows, so its width
 * follows the choice instead of being padded out for the longest one. The
 * label in `ch`, plus `extra` px for the input's own chrome. Its open list
 * sizes itself (`comboboxProps.width: "max-content"`).
 *
 * `extra` is 40 for a plain Select (padding + chevron). A Select with a
 * leftSection needs that section's width on top, so it passes a bigger one —
 * and should pin `leftSectionWidth`, since Mantine's default varies with the
 * size and would make the allowance a guess.
 */
export function fitSelectWidth(label: string, extra = 40): string {
  return `calc(${label.length}ch + ${extra}px)`
}

/** fitSelectWidth for the option `value` names, falling back to the first. */
export function fitOptionWidth(options: { value: string; label: string }[], value: string, extra?: number): string {
  return fitSelectWidth((options.find((o) => o.value === value) ?? options[0]).label, extra)
}
