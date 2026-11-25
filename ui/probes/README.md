# Layout probes

Browser probes for layout geometry that no unit test can check. jsdom has no
layout engine: every box it reports is zero-sized, so an arithmetic error in a
`calc()` expression passes the entire test suite and ships.

Each probe reproduces a layout's *shape* standalone — the real CSS pattern,
not the app's components — and asserts the identities that layout depends on.
It deliberately does not import the app, so that a divergence between what the
app computes and what the layout actually does is exactly what it catches.
(What it cannot catch is drifting from the app itself, so
`ui/src/lib/stickyList.test.ts` pins its copies of the constants back against
the module's.)

Run them by hand. They are not part of `npm test`.

## detail-page-geometry.html

The worktree detail page, wide: can the resource list be scrolled at all?

The list column hands a downward wheel to the page until the details card has
gone under the header, which means its scroller is `overflow-y: hidden` until
then. If the inset the page asks about were never crossed, the list would stay
frozen for good — unscrollable, which reads as broken rather than restricted.

```bash
cd ui && "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --disable-gpu --window-size=1400,800 \
  --dump-dom "file://$PWD/probes/detail-page-geometry.html" \
  | awk '/id="out"/,/<\/pre>/' | sed 's/<[^>]*>//g' | sed 's/&gt;/>/g'
```

The first line is `PROBE PASS` or `PROBE FAIL (n assertions)`; the page title
carries the same verdict. For every combination of card height, banner height,
list length and feed length it asserts the one thing that matters: **if the
list overflows its box, the flip inset is crossed strictly before the page's
maximum scroll.**

Each scenario also prints where the *bare* inset — the header's bottom edge,
with no slack — would be crossed. On a short feed that line reads
`316 = maxScroll (edge-adjacent: would NOT flip)`, which is the bug
`listFlipInset`'s slack exists to prevent, reproduced live: the page's travel
is then the card's alone, so the card's bottom comes to rest on *exactly* the
header's bottom edge, and an IntersectionObserver reports edge-adjacent boxes
as intersecting.

**Run it whenever the detail page's header, details card, Grid or the list
column's offset and cap change**, and keep `FLIP_SLACK` in step with
`ui/src/lib/stickyList.ts` (a test will tell you if you don't).

Why it is worth a file: this arithmetic has been got wrong three times by
reasoning about it instead of measuring. Once by taking Mantine's Grid
negative margin as applying to the top only, which shipped a resource list
that could not be scrolled at all; once by subtracting the flip's slack
instead of adding it, which never flips; and once in a draft probe whose own
output element added 13px of document height and invented margin the real page
does not have.
