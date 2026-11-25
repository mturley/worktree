/** Overflow values that make a box its own scroll container. */
const SCROLLS = /^(auto|scroll|overlay|hidden)$/

/**
 * The nearest ancestor of `el` that scrolls its own content, or null when
 * that is the document.
 *
 * Null means "the document scrolls", which is the caller's cue to use the
 * window — on the worktree detail page that is the narrow layout, where there
 * are no columns, while wide a column is the scrollport.
 *
 * `hidden` counts, deliberately. A `hidden` box is not *user*-scrollable but
 * is still a scroll container that `scrollTop` and `scrollIntoView` move, and
 * the detail page's columns are `hidden` precisely while they hand the wheel
 * to the page — which is when a thread positions itself on mount. Treating
 * `hidden` as "does not scroll" would send that scroll to the window instead
 * and move the page rather than the thread.
 */
export function scrollParent(el: Element | null): HTMLElement | null {
  for (let node = el?.parentElement; node; node = node.parentElement) {
    if (node === document.body || node === document.documentElement) return null
    if (SCROLLS.test(getComputedStyle(node).overflowY)) return node
  }
  return null
}
