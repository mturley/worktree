# Layout probes

Browser probes for layout geometry that no unit test can check. jsdom has no
layout engine: every box it reports is zero-sized, so an arithmetic error in a
`calc()` expression passes the entire test suite and ships.

Each probe reproduces a layout's *shape* standalone — the real CSS pattern,
not the app's components — and asserts the identities that layout depends on.
It deliberately does not import the app, so that a divergence between what the
app computes and what the layout actually does is exactly what it catches.

Run them by hand. They are not part of `npm test`.

## detail-page-geometry.html

The worktree detail page's scroll model: the page's travel must equal the
details card's height, so that a gesture which scrolls the card away ends
there instead of running on into the other column.

```bash
cd ui && "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --disable-gpu --window-size=1400,800 \
  --dump-dom "file://$PWD/probes/detail-page-geometry.html" \
  | awk '/id="out"/,/<\/pre>/' | sed 's/<[^>]*>//g' | sed 's/&gt;/>/g'
```

The first line is `PROBE PASS` or `PROBE FAIL (n assertions)`; the page title
carries the same verdict. It asserts, for every combination of card height,
banner height, list length and feed length:

- the travel the card needs equals the page's maximum scroll — no more (left
  over travel is inertia running into the other column) and no less (the card
  could not leave);
- the card's bottom comes to rest on exactly the header's bottom edge;
- the inset `listFlipInset` actually asks about is crossed *before* maximum
  scroll, so the columns are reachable at all.

**Run it whenever the detail page's header, details card, Grid or column
heights change**, and keep `FLIP_SLACK` in step with
`ui/src/lib/stickyList.ts`.

Why it is worth a file: this arithmetic has been got wrong three times by
reasoning about it instead of measuring. Once by taking Mantine's Grid
negative margin as applying to the top only (which shipped a resource list
that could not be scrolled at all), once by subtracting the flip's slack
instead of adding it (which never flips), and once in a draft probe whose own
output element added 13px of document height and invented margin that the real
page does not have.
