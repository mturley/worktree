/** How wide to make a closed Select; see `fitSelectWidth`. */
export type FitWidth = {
  /** Px for the input's own chrome. Default 40: a plain Select's padding and
   *  chevron. A Select with a leftSection adds that section's width. */
  extra?: number
  /**
   * `ch` per character. `1ch` is the width of the ZERO glyph, which is wider
   * than average text, so a long label overshoots by roughly a pixel and a
   * half a character: 0.8 tracks real text closely, where 1 left "No
   * priority" with ~30px of air on its right. Default 1, for callers sized
   * against the old behaviour.
   */
  perChar?: number
}

/**
 * A closed Select just wide enough for the option it shows, so its width
 * follows the choice instead of being padded out for the longest one. Its
 * open list sizes itself (`comboboxProps.width: "max-content"`).
 *
 * An estimate, not a measurement: it never reads layout, so it costs nothing
 * and works the same in tests. Tune `perChar`/`extra` rather than reaching
 * for a hidden sizer.
 */
export function fitSelectWidth(label: string, { extra = 40, perChar = 1 }: FitWidth = {}): string {
  return `calc(${label.length * perChar}ch + ${extra}px)`
}

/**
 * fitSelectWidth for the WIDEST option, for a dropdown: its width should not
 * follow the selection (Mantine's default is the input's width, which for a
 * Select sized to its value would leave the list cramped and jumping).
 */
export function fitWidestWidth(options: { value: string; label: string }[], fit?: FitWidth): string {
  const widest = options.reduce((a, b) => (b.label.length > a.label.length ? b : a), options[0])
  return fitSelectWidth(widest.label, fit)
}

/** fitSelectWidth for the option `value` names, falling back to the first. */
export function fitOptionWidth(options: { value: string; label: string }[], value: string, fit?: FitWidth): string {
  return fitSelectWidth((options.find((o) => o.value === value) ?? options[0]).label, fit)
}
