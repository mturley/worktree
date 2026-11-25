import { useEffect, useState } from "react"

/**
 * Whether one of the detail page's wide columns should be user-scrollable:
 * the details card has gone (`cardGone`), **or** this column is already
 * scrolled away from its own top.
 *
 * The first clause is the ordering the page is built around — while the card
 * is still visible a column hands the wheel to the page, which scrolls the
 * card away. The second clause is what stops that trapping a column. Scroll
 * the feed deep, move the cursor to the list and scroll up: the page scrolls
 * up, the card comes back, and without this clause the feed freezes part-way
 * down with everything above its offset unreachable until the page is
 * scrolled down again. The same happens when the card's own tab changes
 * height under a scrolled page (Code, which can be very tall, to
 * Environment: maximum scroll shrinks, the browser clamps, the card
 * reappears), and it would catch the Slack thread view positioning itself on
 * mount.
 *
 * **Why a listener is allowed here.** This feature forbids a `wheel`
 * handler, because redirecting a wheel means a non-passive listener calling
 * `preventDefault`, and that makes the browser wait for JavaScript before it
 * scrolls anything. This is a different cost: a PASSIVE listener on the
 * element (not the window) that does nothing but set a boolean as
 * `scrollTop` crosses 0. The list column already carries one for the notes
 * card's tooltip layering.
 *
 * With no element yet it follows `cardGone` alone — nothing is scrolled.
 */
export function useColumnScrolls(el: HTMLElement | null, cardGone: boolean): boolean {
  const [scrolledAway, setScrolledAway] = useState(false)

  useEffect(() => {
    if (!el) {
      setScrolledAway(false)
      return
    }
    const read = () => setScrolledAway(el.scrollTop > 0)
    // Read on subscribe, not only on the next event: a column that mounts or
    // is replaced while already scrolled may never fire one.
    read()
    el.addEventListener("scroll", read, { passive: true })
    return () => el.removeEventListener("scroll", read)
  }, [el])

  return cardGone || scrolledAway
}
