import { useEffect, useState } from "react"

/**
 * Whether `el`'s bottom edge has scrolled up past `topInset` from the top of
 * the viewport — i.e. the element has gone under a fixed band that tall.
 *
 * An IntersectionObserver, NOT a scroll listener: the answer changes twice
 * per visit, so a per-scroll measurement (let alone a `wheel` handler, which
 * would have to be non-passive and `preventDefault`) buys nothing and costs
 * work on the one interaction the caller cares about. `rootMargin` shrinks
 * the root's top edge down to `topInset`, so "intersecting" means "some of
 * the element is still below the band".
 *
 * Returns **true** whenever there is nothing to wait for: `enabled` is false,
 * `el` is null, or the browser has no IntersectionObserver. The fallback is
 * true because a caller's response to `false` is to take user scrolling away
 * from something (see `listScrollerStyle`), so a browser that cannot answer,
 * or a hook that is switched off, must never produce it — a wrong `true`
 * costs the caller its scroll ordering, a wrong `false` costs the user the
 * ability to scroll at all.
 */
export function useScrolledPast(el: HTMLElement | null, topInset: number, enabled: boolean): boolean {
  const [past, setPast] = useState(true)

  useEffect(() => {
    if (!enabled || !el || typeof IntersectionObserver === "undefined") {
      setPast(true)
      return
    }
    const observer = new IntersectionObserver(
      // The LAST entry, not the first: a callback can carry several records
      // for one target, oldest first, and only the newest is where the
      // element is now.
      (entries) => setPast(!entries[entries.length - 1].isIntersecting),
      { rootMargin: `-${topInset}px 0px 0px 0px`, threshold: 0 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [el, topInset, enabled])

  return past
}
