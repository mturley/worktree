# worktree

Go CLI for managing git worktrees. See `docs/design-proposal.md` for architecture.

## Build & Test

```bash
make build     # builds the ui/ frontend then the Go binary (bin/worktree, embeds ui/dist)
make build-web # builds only the ui/ frontend into ui/dist
make test      # runs go test ./..., scripts/stop-running_test.sh, then the ui/ tests
make install   # installs to /usr/local/bin + runs setup
               # Use NONINTERACTIVE=1 make install when running it yourself:
               # the setup step prompts for confirmation and otherwise cancels.
               # It builds first, then asks the new binary (`worktree jobs --running`)
               # whether a server has a background job in flight. If so it prompts
               # [A]bort/[R]etry/[F]orce (scripts/stop-running.sh); NONINTERACTIVE=1
               # aborts instead of asking. A checker that cannot run counts as busy,
               # and so does a server still alive after its SIGTERM: SIGKILL is only
               # ever sent because somebody chose Force.
make dev       # runs the Go API + Vite dev server concurrently (needs mprocs, else prints manual instructions)
make macapp     # builds the mac app into bin/ (go run ./internal/macapp/devbuild; -url/-out flags)
make build-pebble # builds the Pebble watch app (pebble/) into pebble/build/pebble.pbw (needs the pebble tool; CI builds it too)
make test-pebble  # runs the Pebble app's tests: the PKJS Node suite and the host C suite (pebble/test/c)
make clean     # removes bin/, ui/dist contents (keeps ui/dist/.gitkeep), ui/node_modules, pebble/build
```

`worktree ui` starts the web UI: a Mantine + React frontend (`ui/`) served by the Go binary with the built assets embedded. Default port 8475 in production; the Vite dev server (via `make dev`) runs on 5175 and proxies to the Go API server (`--api-only`).

`worktree ui` requires `ui.password` in the config (`worktree setup`
generates one) on every listener, including loopback. It serves plain HTTP
on `127.0.0.1:8475` and, once setup has configured remote access, HTTPS on
every interface at `ui.https_port` (8476). There is no `--bind`.

### Adding a CLI command or setup step

- Every JSON output goes through `printJSON` (`cmd/output.go`): an object with
  `"schema_version": 1` and snake_case fields, never a bare array. Colors go
  through `internal/ui`, so nothing prints ANSI when piped.
- Every new CLI command must be classified for the agent skill: add it to
  `skillReadCommands` (`cmd/agent_help_test.go`) if it changes nothing, or name
  it in the writes section of `internal/agentskill/skills/worktree/SKILL.md`.
  `TestSkillNamesEveryWrite` fails until you do.
- Every new field on `setup.Plan` needs an uninstall decision: undo it in
  `--uninstall` or give it a `Preserve` line. `TestUninstallCoversEverySetupStep`
  fails until you do.

### Writing Go tests: parallel by default, git fixtures from templates

On some machines (e.g. with an endpoint security agent), every process spawn
costs ~100ms and spawns are throughput-limited machine-wide, so a test's cost
is mostly how many `git` processes it starts. `internal/webui` once took ~8
minutes serially; it now runs most tests in parallel.

- **New top-level tests in `internal/webui` call `t.Parallel()` first**,
  unless they (directly or through a helper) do one of the things below —
  then they stay serial. Go finishes every serial test in a package before
  any parallel one resumes, so a serial test may change shared state as long
  as it restores it in `t.Cleanup`/`defer`.
  - `t.Setenv`, `os.Setenv`, `t.Chdir` (Go panics if a parallel test calls
    `t.Setenv`). Helpers that do this include `newTabServer`,
    `unreadSyncFixture`, and anything setting `CMUX_SOCKET_PATH` or `HOME`.
  - Assign a package-level variable, in `webui` or any other package
    (`loginFailDelay`, `editorWaitLimit`, `restorePollInterval`/`Timeout`,
    `taskUnreadLoadHook`, `gitutil.MaxPatchBytes`, …).
- **Production code must not write package globals per `Server`**: tests
  build many `Server`s concurrently. Use a `Server` field, or make the global
  atomic (as `tasks.SetLogf` is).
- **Never build a git fixture from scratch per test.** Use
  `testgit.Worktree`, or `testgit.Template(t, name, build)` for a custom
  fixture (as `forkRepo` does): it builds once per test binary and gives each
  caller a copy without running git. A package using it needs a `TestMain`
  that defers `testgit.RemoveTemplates()`.
- After making tests parallel, run `go test -race ./internal/webui/`.

## Project Structure

- `cmd/` — cobra commands (one file per subcommand)
- `internal/` — packages:
  - `config` — YAML config + env var overrides
  - `db` — SQLite DB lifecycle + schema migrations (Phase 1). Read commands use `OpenRead` (`mode=ro`, never creates or migrates), never `Open`, which migrates and therefore writes. `OpenReadAnyVersion` is the same handle without the schema check, for the few readers that tolerate an older schema themselves (`worktree jobs`, which must not report "no jobs" merely because a migration is pending). A change to `migrate` must bump `schemaVersion` (recorded in `PRAGMA user_version`); `TestSchemaVersionCoversSchema` fails until it does.
  - `registry` — worktree registry (CRUD ops on `worktrees` table)
  - `discovery` — only `IsInsideWorktree` now; worktree discovery moved to DB via `registry.List`
  - `gitutil` — git operations, including the Code tab's read side: main upstream / tracking branch / merge base and ahead-behind (the web layer's `mergeBaseRef` swaps main upstream for the worktree PR's base branch on the remote matching the PR's base repo), `FirstParentCommits` + `ResolveRange` (a run including the list's oldest commit takes its old side from `merge-base(run's newest end, base-ref)`), `SnapshotWorkingTree` (working tree as a tree object via a scratch `GIT_INDEX_FILE`, never touching the real index), `ComputeFingerprint`, and numstat/patch/file contents between revs (`DiffFiles`, `DiffPatch`, `ShowFile`)
  - `gitfetch` — per-repository background `git fetch` scheduler for the Code tab. `New(ctx, interval)` takes the server's lifetime ctx; `Maybe(dir, remotes)` never blocks, dedupes per repo, honours the interval, and skips while a git lock file exists. Never prompts (`GIT_TERMINAL_PROMPT=0`, ssh BatchMode)
  - `github` — PR URL parsing, `PRInfo`, slugs. Pure: no network and no
    `gh` (worktree doesn't need gh). Creating a worktree from a PR reads it
    with the watcher's GitHub token (`worktreenew/prfetch.go`, the library's
    `FetchPRSummaries`), refused while the GitHub watcher is off.
  - `jira` — Jira REST API client
  - `jobs` — the web UI's background jobs (worktree create and delete): the
    `Job` model and states, the `jobs` table store, and `Manager`, which runs
    each job in its own goroutine, persists every change, and fans it out.
    The manager is per-`Server` (`Server.jobs()` builds it lazily), at most one
    unfinished job exists per (kind, target), `Subscribe` returns the visible
    jobs and the change channel under one lock so nothing falls between them,
    and `Recover` marks a dead server's `running` rows `interrupted` at start.
    An outcome's save is retried, and a `running` row with this process's pid
    and no goroutine behind it is healed to `interrupted` wherever it is met,
    so a job can never be stranded with nothing able to dismiss or retry it.
    A job kind is one `jobs.Kind` (`Plan`/`Run`/`Answer`) in
    `internal/webui/jobs_kinds.go`, registered in `Server.jobs()`, plus a start
    route calling `startJob` and some frontend wiring; the architecture doc's
    "Adding a kind" lists all of it. Never writes anything but its own table. See
    `docs/web-ui-architecture.md` "Background jobs".
  - `linked` — assembles the detail pane's "Linked Resources" tab (PR
    description links, Jira Git PR field / description / hierarchy / issue
    links, Slack thread links) from watcher-library sources behind
    interfaces. Pure; the webui adapters and 2-minute cache live in
    `internal/webui/linked_api.go`. Fetched on demand, never polled.
  - `attention` — pure: computes `worktree attention`'s named signals
    (`review_requested`, `changes_requested`, `ci_failing`, `needs_rebase`,
    `assigned_to_you`, `mentioned`, `stale_draft`, `task_due_soon`,
    `blocker_resolved`) and its fixed order (priority rank, signal count,
    newest activity) from facts the caller gathers
    (`webui.Server.AttentionInput`). Needs watcher >= v0.22.0 (`mergeable`,
    for `needs_rebase`; v0.21.0 added `priority_rank` and
    `requested_reviewer_ids`); v0.23.0 is needed for description text (event
    text change, `pr_description_changed`).
  - `agentskill` — worktree's skills for AI agents, embedded from
    `skills/<name>/` (`worktree agent-help` prints `skills/worktree/SKILL.md`),
    plus `StoreDir` and `SkillDirs`. Adding a skill is a new directory there;
    removing or renaming one needs no other code. Installing is
    `internal/setup/skills.go`: real copies in the store
    (`${XDG_DATA_HOME:-~/.local/share}/worktree/skills/`, rewritten each run,
    edits overwritten) and a symlink per skill in `~/.agents/skills` and
    Claude Code's skills dirs. A link is worktree's only if its target sits
    directly in the store, so setup finds stale links by scanning and never
    touches another entry; `.linked-dirs` in the store records every skills dir
    linked into. Setup asks whether to keep installed skills every run.
  - `kubeconfig` — reads a kubeconfig file's current context (cluster
    server URL, user, namespace) for the Environment tab's Kubeconfig
    section. File only: never contacts a cluster, never returns
    credentials. See `docs/web-ui-architecture.md` "Kubeconfig section".
  - `listeners` — parses `lsof`/`ps` output and attributes listening TCP
    ports to worktrees by process cwd (or an ancestor's); `Scan` batches
    `lsof` calls. Served live over `/api/stream` (`listeners_changed`) by
    `webui/listeners.go`, scanning only while a tab wants it. See
    `docs/web-ui-architecture.md` "Listening ports".
  - `linkmeta` — resolves a followed page's title, description, favicon,
    preview image and whether it permits being framed. Used only at add time
    and on explicit refresh: link resources are NEVER polled.
  - `netdetect` — detects this machine's `.local` name (`scutil --get
    LocalHostName`, macOS only) and the LAN IP of the outbound interface.
    Used by setup to offer remote access addresses, and by `worktree ui` to
    warn when the certificate no longer covers them.
  - `notes` — free-text worktree notes + the per-worktree "sync to cmux
    workspace description" flag (`worktree_notes` table). Deliberately kept
    on unregister. See `docs/web-ui-architecture.md` "Worktree notes".
  - `reviewcomments` — draft review comments on a worktree's diff (`review_comments` table, rows keyed by `wdb.Subscriber`, deleted with the worktree via `resources.RemoveAll`, unlike notes). `Capture` builds an immutable anchor (lines, snippet, `ContextLines` = 3 each side) from file content; `Resolve` is a pure function that finds where an anchor sits in the current lines (`current` / `moved` / `outdated`; a snippet with no letter or digit never moves on the snippet alone). Positions are never stored and clients never write them; only `body` changes, guarded by `version` (stale → `ErrConflict`). See `docs/web-ui-architecture.md` "Review comments".
  - `prcomments` — pure helpers for the open PR's review threads in the diff view: `PickPR` (a followed PR is the worktree's when the current branch's upstream is its head branch on a remote whose URL is the head repo, or `refs/pull/<N>/head` on the base repo's remote; judged from cached poller state, never GitHub), `Fingerprint`, `OpenThreads`, `MatchEvents` (`comment:<id>` tag, then title + ExternalTS fallback) and `UnreadIDs`. Fetching and placement are in `webui` (`pr_comments_api.go`, `pr_threads_place.go`); see `docs/web-ui-architecture.md` "PR comments". Needs watcher >= v0.17.0.
  - `notifyprefs` — per-worktree notification toggles (`worktree_notify`):
    a row means on, and the row with an empty resource is the worktree-wide
    "Notify on all". Keyed by `wdb.Subscriber`. Removed with the worktree's
    resources (unlike notes). The notifier and delivery live in `webui`
    (`notifier.go`, `notify_scan.go`, `tabs.go`); see
    `docs/web-ui-architecture.md` "Notifications".
  - `selfid` — the user's own account ID per source (`self_identity`:
    GitHub databaseId, Jira accountId, Slack user ID), resolved by
    `worktree ui` at startup with a 10-minute retry for failures. Every
    unread and notification query appends `selfid.NotMineSQL` so the
    user's own events never count; `IsMine` is its Go twin for the
    per-event unread flag. Requires watcher ≥ v0.10.0
    (`watcher_events.author_id`).
  - `ports` — port range allocation (DB-backed; `port_allocations` table)
  - `resources` — worktree resource tracking (DB-backed; `watcher_subscriptions` + `worktree_primary` table). A resource's user-supplied **custom name/description** live in `watcher_resource_meta` (with an `updated_at` as of watcher v0.4.4); set them via the web UI or `worktree resources set-name <type> <id> --name … [--updated-at …]`. `resources list --json` exposes `custom_name`/`custom_description`/`updated_at`; agent-handler mirrors Slack-thread custom names into its own DB (newest-wins) via this CLI — see agent-handler's Phase 7. `SetMetaAt` preserves an explicit timestamp for that cross-DB replication; plain `SetMeta` stamps now. `Add` refuses any path that is not a **linked git worktree** (`discovery.IsInsideWorktree`, injected as the `isWorktree` package var so tests can drive both answers) — a resource tracked against a repo's main worktree is a subscription nothing ever cleans up, since `worktree delete`/`cleanup` only run against registered worktrees; it returns `ErrNotAWorktree`, which the web API maps to 400. Removal paths stay unguarded so stale rows are always cleanable. Cards are also user-orderable within the focus/related groups: `worktree_primary.sort_order` (nullable — NULL means "never placed by hand" and sorts last, so there is no backfill and a new resource needs no rank to land at the bottom), written by `SetOrder` (declarative, both groups in full) and by `SetPrimary`'s move-to-bottom-on-flip. See `docs/web-ui-architecture.md` "Resource card ordering". There is deliberately **no** prune command: rows for deleted worktrees are soft-deleted tombstones that the global timeline's `archived=true` view still relies on, so sweeping them would destroy history to no benefit. `Load` reads one worktree's own subscriber, so the `task:<id>` hold subscriptions a task's resource blockers keep (`tasks.ReconcileHolds`) never appear in it; see the Gotcha below for queries that scan every subscriber.
  - `tasks` — to-do items attached to worktrees and resources; one master order (fractional keys); membership and archived computed in Go; actor-stamped `task_events`. Spec: `docs/superpowers/specs/2026-10-21-tasks-design.md`.
  - `unread` — per-resource read cursor (`resource_read_cursor`). One cursor
    per RESOURCE, not per subscriber — deliberately unlike agent-handler's
    model, and shared across every worktree tracking the resource. On top of it,
    `event_read` marks single events read or unread (`event_read.go`), overriding
    the cursor either way, matched by id and `ts` so a mark never outlives a
    rewritten CI row. Moving a cursor clears unread marks at or before it. Slack
    threads get no cursor row — worktree never WRITES their read state — but
    it MIRRORS Slack's: the poller caches `last_read` in
    `watcher_resource_state`, and `SlackCursors` compares it against
    `watcher_events.external_ts` (a Slack clock, unlike every other cursor
    here, which uses `ts`). See `docs/web-ui-architecture.md` "Unread".
  - `shellenv` — shell environment variable generation from DB (worktree env)
  - `env` — deprecated; superseded by `shellenv`
  - `dotfiles` — gitignored dotfile copying
  - `setup` — shell RC integration (removed `.git/info/exclude` management); also owns the `worktree setup` Slack step (`setup/slack.go`) that walks the user through extracting Slack session token+cookie and writes them to worktree's `watcher-auth.yaml` (`config.WatcherAuthPath()`)
  - `testgit` — test-only helpers: `Worktree` (a real repo + linked worktree, for tests whose paths must satisfy the `resources.Add` worktree guard) and `Template` (build a git fixture once per test binary, copy it per test without running git); see "Writing Go tests" above
  - `ui` — terminal output
  - `uisession` — web UI login sessions in the worktree DB (`ui_sessions`).
    The cookie holds a random token; the table holds only its SHA-256, the
    session's **handle**, which is also how the UI names a session to revoke
    it. 30-day lifetime; `last_seen_at` rewritten at most every 5 minutes. A session has a scope
    (`""` browser, `"smartwatch"` watch), enforced by path prefix in
    webui's `requireSession`.
  - `uitls` — issues the web UI's HTTPS certificate. Creates a CA and signs
    exactly one leaf in the same call; the CA private key is never
    serialised, so the CA installed on a phone can sign nothing else.
    Changing addresses or renewing therefore means reinstalling the CA on
    the phone.
  - `webui` — HTTP server + API for `worktree ui` (worktree list, timeline, resources, SSE stream, poll loop); also serves the Slack thread view's routes (`/api/thread*`, `/api/slack-*`) from the same binary/port, including the composer autocomplete endpoint (`GET /api/slack-autocomplete`). Every `/api/` request except `POST /api/login` and `POST /api/smartwatch/login` requires a session (`auth.go`); `/api/smartwatch/*` takes it from a bearer token only, never the cookie, for the Pebble watch app (`smartwatch_api.go`, "Smartwatch API" in the architecture doc; its routes include `open-desktop` and `cmux-switch`, which act on the server machine), behind a Host allowlist (`hostguard.go`) and the request-forgery guard (`middleware.go`); see `docs/web-ui-architecture.md` "Authentication and remote access". It also serves the Watcher logs modal's read-only `/api/watchers/resources` and `/api/watchers/log` (see `docs/web-ui-architecture.md` "Watcher log"; requires watcher >= v0.13.0). It serves the Code tab's `GET /api/worktree-git` (status, fingerprints, fetch state; it sits beside `/api/worktree-info`, which keeps its `git` field) and `GET /api/worktree-diff/{commits,files,patch,file}` (`/file` only serves revs `/patch` handed out); see `docs/web-ui-architecture.md` "Code tab and diff view". It also serves the review comments routes (`/api/review-comments*`: list, create, update, delete, clear; the server captures anchors and positions come from `review_comments_resolve.go`); see "Review comments" in the same doc. It also serves `/api/pr-comments*` (summary, `threads`, `locate`; read-only PR review threads, gated on the GitHub watcher toggle); see "PR comments" there. It also serves `/api/pr-write/*` (check, comment, reply, review, submit: the only writes to GitHub, always from an explicit click; see "Writing to the PR" there). It also serves the background jobs routes (`GET /api/jobs`, `POST /api/jobs/{answer,retry,dismiss}`; `POST /api/worktrees/create` and `/delete` only validate and start a job) and streams them on `/api/stream` as one `jobs` snapshot per connect plus a `job` event per change (`jobs_api.go`, `jobs_kinds.go`, `stream.go`); `GuardStop` (`stop.go`) makes the server refuse SIGTERM/SIGINT while a job runs unless a second signal arrives within 5s, and ends the process through an injected `die(sig)` that re-sends the signal to itself (`dieBySignal` in `cmd/ui.go`, so no test here can send a real one) rather than choosing an exit status; see "Background jobs" there. Every GitHub call in `internal/webui` goes through the `ghLib` seam (`gh_lib.go`); `TestMain` swaps it for erroring functions and points `HOME` at a temp dir, so tests can never reach GitHub. The CLI's read commands call the same methods the handlers do, on a `Server` built by `cmd/headless.go` (DB and watcher toggles only; it never listens): `Timeline`, `WorktreeSummaries`, `WorktreeResources`, `AllResources`, `AppUnread`/`UnreadBy`, `AttentionInput`, `ReviewComments`, `PRThreads`, `Linked`, `ScanListeners`, `Search`, `ArchivedResources`, `SlackThread`, `SlackThreadMessages`. `worktree jobs [--running] [--json]` is a read command too, but reads `internal/jobs` straight from the DB. A read command writes nothing and contacts no service, except `pr-threads` and `linked`, which respect the watcher toggles. New read logic goes in a method both the handler and the CLI call, never copied into `cmd/`. See `docs/web-ui-architecture.md` "Timeline" and "Unread".
  - `slackpoller` — polls Slack threads for changes and fans out updates to subscribers (live-tab SSE, in-memory, only while a thread is open in the UI); folded in from slack-mini's `internal/watcher` package (renamed to avoid collision); consumes `github.com/mturley/watcher/slack`'s `Client`/`Thread` types rather than a local `slackapi` package — there is no `internal/slackapi` anymore, it moved to the watcher library (see "Watcher library" below)
  - `slackcreds` — loads Slack token/cookie/workspace domain from worktree's `watcher-auth.yaml` and builds a `github.com/mturley/watcher/slack.Client`
  - `browseropen` — opens a URL in a browser: `Command(url, inCmux, goos)` builds the argv (`cmux open` in cmux, `open`, `xdg-open`), `Default` runs the system opener, never cmux's. Used by `worktree ui`'s launch and the smartwatch open-desktop route.
  - `slackurl` — parses Slack thread URLs into `(channel, threadTS)` and builds the resource ID used to store them as worktree resources
  - `cmux` — cmux CLI wrapper: workspace list/create/select, layout building,
    and `Match` (path→workspace, canonicalizing `Abs → EvalSymlinks → Clean`
    once per side, keyed by the caller's original path — unmatched paths are
    absent, not empty). `cmuxCmd` is a package var so tests can stub exec.
    `FindByDirectory` is now implemented over `Match`, which fixed a latent
    bug: the old raw-string comparison missed any path reached through a
    symlink.
    **Two availability checks, and they are not interchangeable.**
    `IsAvailable` is "CMUX_SOCKET_PATH is set" — cmux is reachable from
    here. `InPane` additionally requires that this terminal IS a cmux pane
    (it declines when `$TMUX` or `$STY` is set), because a tmux server first
    started under cmux hands that variable to every pane it opens
    afterwards, long after any connection to cmux is gone. Gate anything
    that acts on the user's *current pane* — such as `worktree add`'s offer
    to open a workspace — on `InPane`. Keep `IsAvailable` for things that
    drive cmux from wherever they run: `worktree ui`, `worktree list` and
    the web UI — but inside `internal/webui`, call `s.cmuxEnabled()`
    instead, which also honours the Settings modal's "Enable cmux features"
    toggle (`ui.cmux_features_disabled`; see "Config files ↔ Settings modal"
    below and `docs/web-ui-architecture.md` "Settings modal"). When no workspace is opened, `cmd/root.go`'s `cdHint` prints
    the `cd` line instead, since nothing has moved the user into the new
    worktree and a binary cannot cd its parent shell.
    `peek.go` reads a tab for the cmux tab's hover peek (`ReadScreen`,
    `Screenshot`, `MarkdownPath`); screenshots are temp files that never
    outlive their request — see `docs/web-ui-architecture.md` "Tab peek".
  - `macapp` — the mac app: embedded Swift source (`app/`, built with plain `swiftc`, no Xcode project) hosting the web UI's `/mini` page in a dropdown panel (`DropdownPanel.swift`, a nonactivating `NSPanel`) holding a web view. `Build`/`BuildWithURL` stage a bundle and swap it in; `SourceHash` is recorded in `Info.plist` so `worktree setup` (`internal/setup/macapp.go`) rebuilds only when the source changed; `LaunchAgentPlist` must match `app/LoginItem.swift` (a test compares them). `devbuild` backs `make macapp`. The app's unread icon has a backstop besides the page: it runs `worktree unread --json` (`webui.Server.AppUnread`, sharing `worktreeUnreadTotals` with `/api/worktrees`) every 15s. See `docs/web-ui-architecture.md` "Mini view and mac app".
  - `resourceurl` — the single URL→(type, id) detector, shared by `cmd`,
    `webui`, and `worktreenew`. Replaces webui's `inferResource`, which
    hand-copied `cmd/root.go`'s PR pattern with a "kept in sync" comment.
    `internal/github` deliberately keeps its own copy of that regex rather
    than depending on this package, to stay a dependency-free leaf.
  - `safehttp` — the SSRF-safe dialer and address predicate, shared by the
    image proxy and link resolution. Resolves a host, refuses it if ANY
    resolved IP is disallowed, and dials the validated IP directly (pinning
    it, which closes the DNS-rebinding window). This is the ONLY containment
    for outbound fetches — there is no network segmentation behind it. Never
    copy it, never weaken it, and never replace the per-hop dialer check with
    a pre-flight lookup of the requested host.
  - `worktreenew` — the shared worktree creation runner (CLI + web), mirroring
    `worktreedel`. Every run is idempotent and replayable; confirmations are
    answered by replaying the whole request with a flag set, not a
    server-side session.

`worktree add` now only creates worktrees: a Slack URL argument redirects to
`worktree resources add <url>`, and an existing path redirects to
`worktree info <path>`, each with a pointed error rather than a silent
fall-through (which would otherwise create a branch named after the URL).

There are two distinct pollers in play, don't conflate them: (1) the watcher
library's github/jira/**slack** pollers (`watcher/github`, `watcher/jira`,
`watcher/slack`), all called from `internal/webui/poller.go`'s `pollAll` on the
regular DB-backed poll loop, writing `watcher_events`/`watcher_resource_state`
for every subscribed resource — PRs, Jira issues, and (as of Phase 4) Slack
threads alike; (2) worktree's own live-tab `internal/slackpoller`, an
in-memory SSE poller that only runs while a Slack thread is open in the UI,
for near-real-time updates to that one thread. Slack used to only have (2);
now it has both.

Slack threads are worktree resources (`worktree add <slack-thread-url>`). In the web UI they are **selected like any other resource** on the worktree detail page: selecting one renders the thread in `ResourceDetailPane` where a PR/Jira resource would show its filtered activity feed. There is no separate "Slack" tab (removed in Phase B, along with the old thread rail) — see `docs/web-ui-architecture.md` "Slack thread view" for the full map (routes, DTOs, frontend structure). Slack credentials live in worktree's own `watcher-auth.yaml` (`config.WatcherAuthPath()`: `$XDG_CONFIG_HOME/worktree/watcher-auth.yaml` or `~/.config/worktree/watcher-auth.yaml`, 0600), set via the `worktree setup` Slack step or Settings → Connected Services → Slack.
- `ui/` — Mantine + React frontend for `worktree ui` (Vite build; output embedded into the Go binary via `ui/dist`)
- `pebble/` — the Pebble watch app (C watchapp + PebbleKit JS, Pebble Time 2 / `emery`), a client of the bearer-token `/api/smartwatch/*` API. Built by `make build-pebble` and by CI (`.github/workflows/pebble.yml`, the repo's only workflow), never by `make build`. It keeps the connectivity spike's UUID; the PKJS logic is Node-tested CommonJS (`src/pkjs/app.js` dispatches each watch request) and the pure C units are host-tested (`pebble/test/c`). The app's design is `docs/superpowers/specs/2026-12-01-pebble-watch-app-design.md`. See `pebble/README.md`, and `docs/reverse-engineering/pebble-platform.md` for how the platform really behaves.
- `docs/` — design documents and feature catalog; see `docs/web-ui-architecture.md` for the web UI (backend routes, DTOs, frontend structure, gotchas)

## Config files ↔ Settings modal — keep them in sync

The web UI's Settings modal edits every user-facing key of two files:
worktree's `config.yaml` (`internal/config.Config`, which also holds the
watcher preferences `github.bot_usernames`, `jira.bot_usernames` and
`jira.custom_fields` through the embedded `wconfig.GitHubBehavior` /
`wconfig.JiraBehavior`) and worktree's `watcher-auth.yaml`
(`config.WatcherAuthPath()`, library format `wconfig.Config`, credentials
only). worktree shares no credential file with any other tool. Tabs are organised by what they configure, not by
file: General, Connected Services (GitHub / Jira / Slack sub-tabs, each
gathering that service's keys from every file), Notifications
(`notifications.*`), UI Access (`ui.*`) and Devices. Put a new key on the tab for what it configures, and update
`ui/src/components/settings/tabDirty.ts` so its tab's unsaved dot sees it.

**Any change to a key in any of these — added, renamed, removed, or a
watcher re-pin that changes them — must update the modal in the same
change:**

1. `internal/config/editable.go` (`Editable`, `ReadEditable`, `WriteEditable`)
   for worktree keys; `internal/webui/settings_watcher.go` for watcher keys.
2. The DTO and PUT handler (`internal/webui/settings.go` /
   `settings_watcher.go`; secrets go through `settings_creds.go` and are
   never returned).
3. `settingsKeyPaths` in `internal/webui/settings_keys.go` — or
   `settingsKeyExclusions` with a reason, if the key must never be shown.
4. `ui/src/api/types.ts`, and the tab's panel in `ui/src/components/settings/`.
5. Tests on both sides.

`settings_keys_test.go` fails until steps 1-3 are done; it cannot check the
frontend, so step 4 is on you. The test's two roots (worktree
`config.Config`, `wconfig.Config`) are hard-coded: a
**new config file or root struct** must also be added to the `files` map in
`TestSettingsModalCoversEveryConfigKey` (`internal/webui/settings_keys_test.go`),
with the matching key (the same file key) in `settingsKeyPaths` (and in
`settingsKeyExclusions` if needed) in `internal/webui/settings_keys.go`, and
to the modal, or it will be silently unchecked. See
`docs/web-ui-architecture.md` "Settings modal".

## Watcher toggles — a disabled service is never contacted

`watchers.{github,jira,slack}: false` in worktree's `config.yaml` turns a
service off for worktree (not agent-handler). **Any new code that contacts
GitHub, Jira or Slack, or reads their credentials, must check
`s.WatcherEnabled(config.Service…)` first** (or, for Slack, go through
`s.SlackClient`, which `GateSlack` wraps, and guard handlers on
`s.slackOn()`). On-demand views must degrade to what the DB already has. See
`docs/web-ui-architecture.md` "Watcher toggles".

## Watcher library

worktree is a **consumer** of `github.com/mturley/watcher` (GitHub
`mturley/watcher`, maintained locally at `~/git/watcher`). worktree does not
implement its own polling engine, event schema, or DB layer for external
resources — it pins a released version of the library (see `go.mod`) and
calls into it for:

> **IMPORTANT — separate DB, shared SCHEMA only.** worktree has its OWN watcher
> database (`${XDG_DATA_HOME:-~/.local/share}/worktree/worktree.db`). agent-handler,
> the library's other consumer, has a DIFFERENT database file
> (`~/.agent-handler/data/handler.db`). They share only the library's *schema* and
> code — never rows. worktree's subscriptions (subscriber `worktree:<path>`) and
> handler's (subscriber `handler:<session>`) live in physically separate SQLite
> files; there is no shared table, no cross-tool row, no joint query. Do not reason
> about "the other tool's subscriptions" as if they were in this DB — they are not.
> The only worktree↔handler interop is at the CLI level (handler shells out to the
> `worktree` binary; see agent-handler's Phase 5). If you ever think a change here
> could affect handler's data directly, stop — it can't; the coupling is CLI + schema,
> not database.



- the resources DB (`watcher_subscriptions`, via `internal/resources`)
- the PR/Jira/**Slack** pollers (the in-process poll loop in
  `internal/webui/poller.go` — `worktree ui` has no external scheduler; see
  `docs/web-ui-architecture.md` "Polling model")
- timeline events (`watcher_events`, `watcher_event_resources`)
- cached resource state (`watcher_resource_state`) shown in the web UI's
  resource cards
- the Slack Web API client + domain types (`github.com/mturley/watcher/slack`)
  — as of Phase 4 there is no local `internal/slackapi` package; worktree's
  own `internal/slackcreds` and `internal/slackpoller` consume the library's
  `slack.Client`/`slack.Thread` directly

### IMPORTANT: cross-repo coordination

Any worktree change that needs new/changed poller behavior, schema, event
types, cached-state fields, or DB APIs is **cross-repo work**:

1. Make the change in `~/git/watcher`, with tests (`go test ./...` there).
2. Commit, then cut a new library release tag (e.g. `vX.Y.Z`) and **push
   both**: `git push origin main` and `git push origin vX.Y.Z`.
3. In this repo, re-pin: `go get github.com/mturley/watcher@vX.Y.Z && go mod
   tidy`, then rebuild/re-test. If the re-pin changes `wconfig.Config`,
   `wconfig.GitHubBehavior` or `wconfig.JiraBehavior`, follow "Config files ↔ Settings modal" —
   `settings_keys_test.go` fails until you do.
4. Rebuild worktree (`make build`).

Do NOT work around a library limitation with a local patch here — fix it in
the library and re-pin. The library is also consumed by `agent-handler`, so
behavior must stay correct for multiple consumers.

Worked example: Phase 2 needed PR author in the web UI's resource cards. PR
author (shown) and Jira reporter (cached for future use, not yet displayed)
were both added to `buildPRStateJSON`/`buildJiraStateJSON` in `~/git/watcher`,
released as `v0.2.5`, and re-pinned here (`go.mod` now pins
`github.com/mturley/watcher v0.2.5`).

Poller/source bugs (missing event types, dedup false-positives, GraphQL/REST
query gaps, missing cached fields) are **library bugs** — diagnose and fix
them in `~/git/watcher/github/` or `~/git/watcher/jira/`, not here.

**Gotcha:** `watcher_subscriptions` rows are keyed by the canonical
`wdb.Subscriber(path)` (`internal/db`), never a raw `"worktree:" + path`
concat — see `docs/web-ui-architecture.md` for the full explanation (it bit
the Phase 2 build repeatedly, especially on macOS/symlinked paths). Any new
code joining worktrees to their subscriptions must canonicalize through
`wdb.Subscriber`.

**Not every subscriber is a worktree.** A task's resource blockers hold
`task:<id>` subscriptions (`tasks.HoldSubscriber`, kept in step by
`tasks.ReconcileHolds`) so the resource stays polled while no worktree
follows it. Any query that iterates or joins `watcher_subscriptions` to mean
"followed by a worktree" (timelines, all-resources, archived detection,
unread, notifications) must restrict to `worktree:` subscribers
(`subscriber LIKE 'worktree:%'` or `wdb.WorktreePathFromSubscriber`) —
including tombstones, so a released hold never looks like "last followed".
Only polling (`watcherdb.ActiveResources`) counts holds, deliberately.

## Reverse-engineering documentation — READ AND MAINTAIN

`docs/reverse-engineering/slack-web-api.md` documents how Slack's (largely
undocumented) Web API behaves — auth, endpoints, payload shapes, quirks — as
verified by direct experimentation. BEFORE working on anything touching the
Slack API (`github.com/mturley/watcher/slack`, the slackpoller, message
rendering, auth), read that file first. AFTER you learn anything new about how Slack works (a new
field, changed response shape, new endpoint, auth quirk, rate-limit behavior,
block type), update that doc in the same change and add a regression fixture
rather than silently working around it. Treat the doc as part of the deliverable.

`docs/reverse-engineering/pebble-platform.md` does the same for the Pebble
platform (the Pebble mobile app, PebbleKit JS networking, settings pages,
AppMessage, the SDK). Read it before working on `pebble/` or
`/api/smartwatch/*`, and add anything new you learn about the platform to it
in the same change. Note that the live `worktree ui` server, its database and
the watch are on the user's own machines: from a cloud session, hand off
anything that needs them (inspecting the live server or DB, installing for a
real test, running on the watch) with exact steps.

## Slack conventions (folded in from slack-mini)

- **`github.com/mturley/watcher/slack` (in the watcher library, not this repo)
  contains all Slack payload quirks.** It returns domain structs (Message,
  User, Thread, Reaction, File, Attachment, Block/Element, BlockKit), never
  raw Slack JSON. The rest of the codebase never touches raw Slack JSON.
  `normalize.go`'s `normalizeMessage` is the single per-message mapper — new
  message fields go there so thread fetches and posted replies both get them.
  Any change here is cross-repo work (see "Watcher library" above): fix it in
  `~/git/watcher/slack/`, re-release, re-pin.
- **Rendering pipeline — do NOT reinvent.** Render a message's typed `blocks`
  via `RichText.tsx` (rich_text) — the primary path; never reparse `text`. When
  only an mrkdwn *string* is available (block-less `text` fallback, attachment
  text, Block Kit section/context text), use the SHARED `ui/src/lib/mrkdwn.tsx`
  (`<Mrkdwn>`) — never write a second mrkdwn parser. Block Kit inside attachments
  renders via `BlockKit.tsx` (delegates rich_text back to RichText). Emoji
  resolution is shared via `lib/emoji.ts` + `lib/renderEmoji.tsx`.
- **Never auto-mark threads read.** Only the explicit "Mark thread read" action
  calls `subscriptions.thread.mark` — viewing a thread must not mark it read.
- **Writes are optimistic + rolled back on failure** via `useThread.applyLocal`
  + `refresh()` (replies, mark-unread, reaction toggles). There is no send
  allowlist (dropped in the fold-in) — writes are unrestricted.
- **Slack test fixtures (`~/git/watcher/slack/testdata/`, formerly
  `internal/slackapi/testdata/`) MUST be synthetic/sanitized** — real JSON
  structure, but NO real Slack content (names, message text, links) and NO
  secrets. Never commit captured real payloads.
- **Slack creds are the user's own session credentials** (xoxc- token + xoxd-
  cookie), stored in worktree's `watcher-auth.yaml` (0600). Treat like a password;
  never commit. Tokens expire every 1-2 weeks → re-run `worktree setup`.
- **ThreadResponse wire quirk:** top-level keys are camelCase, but the embedded
  `slack.Message` (from `github.com/mturley/watcher/slack`) + nested structs
  serialize PascalCase (Go defaults). The
  TS types in `ui/src/api/slackApi.ts` mirror this (e.g. `message.TS`,
  `reaction.UserIDs`); nil slices/pointers marshal to `null` → TS guards them.
