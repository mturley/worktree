# Follow cmux in the window chrome — short design

2026-12-10. A small change, approved in conversation.

## Intent and why

Following cmux is a property of the **window**, so it belongs in the window's
chrome rather than in the page's header. Two-way sync stays in the page
banner, where it reads as a qualifier on "you are following" rather than a
separate switch.

This is not required by anything — the page's own toggle works. It is a
"feels nicer" change the user asked for, and the cost is one boolean crossing
the bridge.

## Goals

- A Follow cmux toggle at the **trailing** edge of each full window's toolbar,
  away from the navigation controls, which are leading.
- It reflects that window's page, since following is per-window and each
  window is one page.
- It hides when cmux is not available, matching what the page's toggle
  already does.
- Under the mac bridge the page hides its own `FollowCmuxToggle`.
- The banner keeps two-way sync **and** the yellow state that names a
  workspace with no worktree — a toolbar holds controls, not sentences.

## Non-goals

- Two-way sync does not move. Its meaning depends on the banner's sentence.
- No change to browser behaviour: without the mac bridge, nothing differs.
- No change to what following means, or to `CmuxFollower`'s rules.
- No Swift tests — there is still no harness. The page side gets vitest
  coverage; the toolbar gets the user's eyes.

## Constraints

- `useFollowCmux` state lives in `sessionStorage` (`sessionFlag`), which the
  app cannot read. The page must stay its owner.
- Each `FullWindow` has its own toolbar and its own page, so per-window
  follow needs no coordination.
- `macapp.BundleID` / `ExecName` unchanged; commits `--signoff`.

## Approaches

1. **Move both toggles to the chrome.** Rejected: the user wants only
   follow there, and two-way sync's meaning depends on the banner's text.
2. **The chrome owns the state and tells the page.** Rejected: it would
   desync on reload, and the page already persists it correctly.
3. **Report-and-set, page as owner.** Chosen. The page reports
   `{available, following}` whenever either changes; the app exposes a setter
   the toolbar calls. Same shape as `window.__worktreeNavigate`, so the
   precedent and its probe/absent semantics already exist.

## Decided

- Toolbar item sits at the trailing edge, after a flexible space.
- The banner's **"Stop following" button hides under the mac bridge**: the
  toolbar toggle is right there, and two controls for one boolean invite them
  to disagree.
- The toolbar item is hidden, not disabled, when cmux is unavailable — the
  page's toggle does the same, and a disabled control invites a hunt for why.

## Left to the builder

- Which AppKit control the toolbar item wraps, and whether it carries a
  visible label.
- Whether the page reports on an effect or inside the setter's callback.
