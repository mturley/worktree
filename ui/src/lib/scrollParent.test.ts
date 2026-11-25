import { describe, it, expect } from "vitest"
import { scrollParent } from "./scrollParent"

describe("scrollParent", () => {
  /** Nests the given overflow-y values, outermost first, and returns the leaf. */
  const nest = (...overflows: string[]) => {
    let node = document.createElement("div")
    document.body.appendChild(node)
    const made: HTMLElement[] = []
    for (const o of overflows) {
      const child = document.createElement("div")
      child.style.overflowY = o
      node.appendChild(child)
      made.push(child)
      node = child
    }
    const leaf = document.createElement("div")
    node.appendChild(leaf)
    return { leaf, made }
  }

  it("finds the nearest scrolling ancestor", () => {
    const { leaf, made } = nest("auto", "visible")
    expect(scrollParent(leaf)).toBe(made[0])
  })

  it("prefers the nearest one", () => {
    const { leaf, made } = nest("auto", "scroll")
    expect(scrollParent(leaf)).toBe(made[1])
  })

  it("sees a frozen column, which is hidden but still scrollable", () => {
    // The detail page's columns are `hidden` while they hand the wheel to the
    // page, and that is exactly when the thread positions itself on mount —
    // programmatic scrolling works on a hidden scroll container.
    const { leaf, made } = nest("hidden")
    expect(scrollParent(leaf)).toBe(made[0])
  })

  it("ignores an ancestor that does not scroll", () => {
    const { leaf } = nest("visible", "visible")
    expect(scrollParent(leaf)).toBeNull()
  })

  it("returns null when the document is what scrolls", () => {
    const leaf = document.createElement("div")
    document.body.appendChild(leaf)
    expect(scrollParent(leaf)).toBeNull()
  })

  it("returns null for null", () => {
    expect(scrollParent(null)).toBeNull()
  })
})
