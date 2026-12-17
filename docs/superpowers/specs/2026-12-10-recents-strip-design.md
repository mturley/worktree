# The recents strip — design

2026-12-10. Settled in conversation with Mike; this document is the record.

## Intent and why

Mike's surface for worktree is one window (the mac app's, or a pinned browser
tab). Today navigating to another worktree **changes that window**, so the
worktree he was in is gone from under him. External steering from the menu bar
makes it worse: a notification click can take the window somewhere else
entirely.

He wants a row of recently-visited worktrees he can move between, where a
worktree's place is *its own* and never gets hijacked. In his words, it is
"mostly a quick way to navigate between recent worktrees, with a little more
control over which recent ones I care about."

**The feature is not a container that holds pages. It is navigation becoming
routing.** Clicking "home" anywhere focuses the Home entry rather than
navigating the current one to home; clicking into worktree X anywhere focuses
X's entry, creating it if needed.

## Goals

- A strip of recently-visited worktrees, **auto-added on visit**, ordered by
  the user (draggable), closable, each showing its **unread count**.
- A pinned **Home** entry, always first, neither closable nor unpinnable.
- **Entries are pinnable** beyond Home, which exempts them from eviction.
- A **cap** on unpinned entries, evicting the least-recently-visited.
- **Routing:** navigating to a worktree focuses its entry or creates one; never
  repurposes another entry.
- Entries render the worktree's **cmux workspace title and colour**, the way
  the worktree details page heads itself — through a **shared component**, so
  that rendering can change in one place later.
- The favicon **back-to-home button moves out of the worktree details page
  header into the strip**, which reshapes that header.
- **The strip hides itself when there would be only one worktree entry**,
  leaving today's layout with the favicon button back in the details header.
- A **clear recents** action, which collapses the strip into that hidden state.
- Survives a reload; gone on quit.

## Non-goals

- **No sub-tab state.** Mike does not need the selected resource remembered
  when returning to an entry. This is load-bearing: it means entries need not
  stay mounted, so there is no hidden-pages machinery.
- Recency is not persisted across quit. **Pins are** — see Settled, item 4.
- **No pinned cmux entry.** That idea was replaced by making follow-cmux a
  window-level property, now a toolbar toggle in the mac window.
- No native macOS window tabs.
- No change to the mac app. See Approaches.
- Not opt-in: it is the navigation UI. *(My call — he wanted it in a pinned
  browser tab too, so a setting would only add a way to be inconsistent.)*

## Anti-goals

These would make it a failure even if everything above worked.

- **An entry hijacked to another worktree.** The whole point is that a
  worktree's place stays its own.
- **A strip that is always there.** With one worktree it must get out of the
  way entirely, including giving the favicon button back to the page header.
- **Preserving per-entry page state.** It invites keeping every page mounted,
  which is the cost this design exists to avoid.
- A worktree reachable only through the strip — every current path must still
  work, in a browser with no strip history as much as in the app.

## Constraints

- **SPA navigation is invisible to the app.** WebKit's `decidePolicyFor` sees
  only document-level navigations, and every worktree click is a wouter
  `pushState`. So routing **cannot** be imposed from Swift; the page must do
  it. (An earlier draft went on to call "every path must go through the router"
  the real work. That was wrong, and the builder check corrected it — see
  Settled, item 1: observing the location rather than wrapping `navigate`
  makes that whole class of bypass disappear.)
- **`sessionStorage` does not survive a cmux pane restore.** A cmux UI pane
  coming back from sleep is a brand-new JS context, which is the documented
  reason `home=` lives in the URL (`ui/src/lib/homeWorktree.ts`). So anything
  kept only in `sessionStorage` is wiped on every restore, in one of the two
  surfaces this feature is for.
- **Unread counts already exist.** `/api/worktrees` returns per-worktree
  totals; the home page's badges read them. No new endpoint.
- `sessionStorage` is per document, which is per window — the granularity the
  strip wants, and the same reason follow-cmux works as a window property.
- The existing steer (`window.__worktreeNavigate`, app side `steer`) already
  navigates the page. If the page routes, **external steering lands in the
  strip with no Swift change at all.**

## Approaches

Four were considered; the first recommendation was wrong and was corrected
mid-conversation.

1. **Native macOS window tabs.** Re-enable `tabbingMode` (deliberately
   `.disallowed` today). Free tab bar, dragging, overflow, ⌘1-9. **Rejected:**
   each tab is an `NSWindow`, so "window-level" follow-cmux would attach to the
   wrong granularity — back to per-tab, which Mike had just moved away from.
   No native concept of a pinned tab either.
2. **Custom AppKit tab bar, one web view per tab.** Full control; per-tab state
   free. **Rejected on reconsideration.** I recommended this first, because
   tabs seemed to need independent per-tab state. Mike then pointed out the
   value is "the app being a canonical window where external steering switches
   tabs", not a bespoke tab implementation — and that another user might want
   the same in a pinned browser tab. He was right, and my recommendation was
   stale by one message: **his own earlier decision to make follow-cmux
   window-level had already removed the reason to favour it**, and I had not
   re-examined it. It also costs N React trees and N live `/api/stream`
   connections.
3. **In-page strip with every entry mounted and hidden.** Keeps per-entry page
   state without N web views. **Rejected:** Mike does not want sub-tab state,
   so it pays real cost for something unwanted.
4. **In-page strip where an entry is a remembered worktree.** Chosen. The
   strip is a component plus a list of worktree paths in `sessionStorage`;
   switching is an ordinary navigation that react-query's cache keeps fast.
   One stream, one React tree, no AppKit, and it works in a browser.

## Decided

- Cap: **8 unpinned entries**. Pinned are exempt and sort **ahead** of
  unpinned. Home is always first. *(My call.)* **Superseded 2026-12-17**: the
  cap is **9 entries including pins**, so a wall of pins cannot widen the
  strip and every tab has a Cmd+number key. Pins still sort ahead and are
  still never evicted. See "Cap and eviction" in
  `docs/web-ui-architecture.md`.
- Eviction takes the **least-recently-visited unpinned** entry. *(My call.)*
- Closing the active entry moves to its **neighbour**, falling back to Home.
  *(My call.)*
- The strip renders **above the page content and below any banner**. *(My
  call.)*
- Hidden entirely when fewer than two worktree entries exist; the favicon
  back-to-home button returns to the details page header in that state.
- Clear recents drops every unpinned entry. *(Open: whether it also unpins —
  see below.)*

## What's left to the builder

- The drag mechanism, and whether reordering is persisted separately from
  recency.
- Where exactly the strip mounts in `App.tsx`, and how Home is represented in
  the entry list (a real entry, or a fixed leading element).
- Whether **clear recents** also unpins pinned entries or only drops unpinned
  ones. Dropping only unpinned is the safer reading of "clear recents", but it
  means the strip may not actually collapse, which was the stated appeal.
- Whether an entry for a worktree that has since been deleted is pruned
  eagerly or on next visit.
- How the strip behaves on the home page itself (the Home entry active, with
  worktree entries beside it).

## Settled after the builder check — 2026-12-11

A fresh engineer read this document cold and reported what they would have to
guess at. Four answers are Mike's; the rest are mine, recorded as mine.

### Mike's decisions

1. **A strip click keeps following cmux on — and the rule that would have
   stopped it is deleted outright.** `CmuxFollower` turns following off on any
   navigation away from a worktree page it did not itself make ("the user has
   chosen where to be"). A strip click has that shape, so as it stood the first
   strip click would silently disable following and flip the mac window's
   toolbar toggle — constantly, since the strip is primary navigation.

   Mike then opened the wider question, and the answer is to **remove the rule
   rather than special-case the strip**. The rule exists because following was
   **destructive**: a cmux switch *replaced* where you were, so if you had
   deliberately gone somewhere the next switch would yank you off it, and
   turning following off was a guess at intent you had no way to express. Two
   things changed. Following is now **visible** — a toolbar toggle in the app,
   the banner in a browser — so there is no hidden state to be puzzled by. And
   with the strip, being moved is **recoverable in one click**, because the
   worktree you left is still an entry. The rule is now guessing at intent the
   user can state directly, and deleting it reaches Mike's chosen outcome with
   *less* code than a third category of navigation would.

   **The cost, which Mike accepted knowingly.** The unsaved-edits prompt fires
   more often: today one navigation silently ends the following and the asking
   stops; without the rule, working in a worktree while cmux moves around
   prompts each time. The escape hatch already exists and is explicit —
   `CmuxFollower`'s prompt turns following off when you choose "stay here". The
   change is *explicit over inferred*. It also **changes plain browser tabs**,
   where there is no strip to make being moved recoverable; Mike was told that
   and chose it anyway.

   Note what does **not** change: switching entries still unmounts the page,
   because entries deliberately keep no sub-tab state. "Recoverable in one
   click" means the worktree, not a half-written comment — which is exactly why
   the prompts stay.

2. **Everything that lands on a worktree adds an entry** — a click, a cmux-driven
   switch while following, a steer from the menu bar, a notification click.
   Mike chose this over my recommendation, which was that only his own
   navigation should add. **The consequence, recorded because it was argued
   against:** with following on, the strip reflects cmux's movements, so a busy
   session can push genuinely-recent entries past the cap. Pinning is the
   protection, and eviction taking the least-recently-*visited* unpinned entry
   ages cmux noise out first. If it proves annoying in use, the cheapest
   remedies are a larger cap or preferring to evict entries never clicked —
   both late tweaks, not redesigns.

3. **The strip's Home entry takes the back link and the unread-elsewhere
   flash** from the detail header's anchor. `HomeWorktreeBanner` stays as it
   is: `?home=` is about surviving a cmux pane restore, not about navigation.
   Esc behaviour is unchanged, which means the Esc key hint stays with the
   header rather than moving.

4. **Pins live in `localStorage`; recency stays per-window.** Recency is
   genuinely per-window and ephemeral; a pin is a preference and should outlive
   a session and a pane restore. Two stores, reconciled on load: the pin set is
   global, the order and recency are the window's.

### My calls

5. **Routing observes the location; it does not wrap `navigate`.** An effect
   that reacts to the current location (mount, `popstate`, `pushState`) catches
   every path for free: `browserNotify.ts`'s module-level `navigate` (which
   already hand-applies `withHomeParam` precisely because it bypasses
   `useHomeLocation`), WebKit back/forward and ⌘[ and trackpad swipe (which
   change the location with no `navigate` call at all), the `noHook` →
   `window.load` fallback, plain deep links, and reloads. Wrapping `navigate`
   would miss all of those and need explicit work for each.
   *Cost if wrong: the strip could in principle react to a location change it
   should have ignored, which is a smaller failure than silently missing one.*

6. **An entry is a worktree path, not a location, and the incoming target
   always wins.** This resolves a contradiction in the first draft, in favour
   of Mike's own "don't remember the selected resource". Consequence: returning
   to an entry lands on the bare worktree page, and the seven call sites that
   navigate with a payload (`?resource=`, `?task=`, `?diff&prcomment=`, and
   three that carry `history.state`) need no changes and keep working.

7. **The strip is sticky, above the detail page's own sticky header.** The
   detail page measures `headerHeight` to drive the resource list's sticky
   offset, pinned cards, `ResourceDetailPane`'s insets, the Slack thread view's
   scroll insets and `DiffView`'s height. A non-sticky strip would scroll away,
   which is wrong for primary navigation, so the strip's height must feed that
   measurement rather than fighting it. **The hide rule makes this change
   mid-session** — the home page, a one-entry detail page and a two-entry
   detail page are three different heights — so the measurement has to be live,
   not read once.

8. **The shared cmux component is overflow-parameterised, and the strip shows
   one workspace.** `CmuxWorkspaceTitles` renders every match, one title each,
   and both existing renderers deliberately wrap rather than truncate because a
   workspace title carries status worth reading. A strip entry is one line and
   must truncate, so the extraction adds an overflow mode and touches the detail
   header's rendering as well — which is the point of sharing it. A worktree
   matching several workspaces shows the first; the strip is a navigator, not a
   status display. Outside cmux the entry shows the worktree name with no colour
   bar, which the shared component does not render at all.

9. **Notification tab-targeting is unchanged.** `internal/webui/tabs.go` picks
   a tab by exact worktree match. A window holding an entry for worktree B
   while sitting on A is arguably the better target, but the strip is page-side
   and the server has no business knowing about it. Explicitly out of scope.

### Still left to the builder

The original list stands, minus what items 5-9 settle, plus one the check
raised and I am leaving open because it is cheap either way: whether **clear
recents** also unpins. Dropping only unpinned entries is the safer reading, but
then the strip may not collapse, which was the stated appeal.
