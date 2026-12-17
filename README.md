# <img src="ui/public/favicon.svg" width="36" height="36" align="top" /> worktree

**[Quick start](#quick-start)** · **[CLI reference](docs/cli.md)** · **[Setup guide](docs/setup.md)** · **[Configuration](docs/configuration.md)**

In the day-to-day life of a software engineer, here are some things that suck:
* Keeping track of all your conversations and updates scattered across places like GitHub, Jira, Slack and elsewhere.
* Keeping your to-do list in sync with all that disorganized and ever-changing external context related to each task.
* Running a single dev server on one branch at a time when you’re working on and reviewing multiple branches.
* Logging into a single remote dev environment (e.g. k8s cluster) at a time when you’re working with different environments per branch.
* Having multiple editor windows open on multiple branches and not quickly knowing which is which.

**worktree** brings your work and its context together in one place. It gives each thing you're working on an isolated, complete home: a git worktree with its own reserved port range and kubeconfig, a unified feed of activity from PRs, Jira issues and Slack threads related to that worktree, and a to-do list that tightly couples each task with its related conversations, reference material, activity and code. This isolation and consolidation make mental context switching both less frequent and more streamlined, allowing you to multitask more effectively and reduce the overall mental load of your work.

In other words, it is an engineer stress reduction tool.

## Highlights

### The `wt` CLI

The CLI lets you and your AI agents create, manage and navigate worktrees and everything attached to them, and automatically sources worktree-scoped environment variables when you `cd` so your shell and scripts can leverage the isolated environments. The CLI has rich access to cached GitHub/Jira/Slack activity, and its agent skill teaches your AI how to ask it about what’s going on with your work.

### The local web UI

The UI gives each worktree a live inbox of its outside activity with configurable push notifications, an environment view (vars, listening ports and kubeconfig context), a code view (diff, PR comments and local comments for your AI), a lightweight embedded Slack thread client for quick replies, a hierarchy tree for Jira issues, a feature-rich to-do list and a notes field. Its home page gives you a combined view across all worktrees and a powerful search bar. A strip of recently-visited worktrees keeps the ones you're moving between a click apart. It works great on your phone. It also has a ton of optional integrations with [cmux](https://cmux.com/), like a tab/pane manager and two-way focus sync so you can keep the worktree details for the active cmux workspace up on a second screen.

### The macOS app

A mini version of the web UI lives in your menu bar for a quick view of your tasks and unread activity.

## Here are some pretty screenshots

They may be out of date, I'm adding features to this thing all the time.

![The worktree web UI: worktree cards with their PRs, Jira issues and Slack threads, beside a live activity feed](docs/images/hero.png)

![The worktree web UI on a worktree details page with a PR selected](docs/images/hero-detail.png)

![The worktree CLI showing `wt list` and `wt cd` examples](docs/images/cli-detail.png)

-----
> HEY FYI - I'm in the middle of rewriting my README, below this point there are missing screenshots and some sections that I want to reorganize and slim down.
-----

## Quick start

You need `git`, [Go](https://go.dev/dl/) (1.26+) and Node.js with `npm` (to build the web UI).

**1. Install**

```bash
git clone https://github.com/mturley/worktree.git
cd worktree
make install    # builds the UI and the binary, installs to /usr/local/bin, then runs setup
```

**2. Set up.** `make install` runs `worktree setup` for you. It's a re-runnable wizard that sets up your directories and shell hook, generates the web UI password, connects GitHub, Jira and Slack, and on macOS offers to install the [mac app](#as-a-mac-app-macos). Each service is optional. Run `worktree setup` again any time to fix or add something. See the [setup guide](docs/setup.md) for details.

**3. Start the web UI**

```bash
worktree ui     # http://127.0.0.1:8475, opens in your browser
```

Log in with the password setup printed. If you lost it, the login page tells you where to find it.

**4. Create a worktree.** From the UI's **New worktree** button, or from inside a git repo:

```bash
worktree add my-feature                                  # a new branch
worktree add 1234                                        # PR #1234 in this repo
worktree add https://github.com/org/repo/pull/1234       # any PR, by URL
worktree add https://your-org.atlassian.net/browse/PROJ-56   # a Jira issue
```

The command is also installed as `wt`.¹ To update, `git pull` and run `make install` again. The web UI shows a banner when there's a newer version on `main`.

Next: the [CLI reference](docs/cli.md) lists every command, and the [configuration reference](docs/configuration.md) covers every setting.

## Every worktree is its own environment

Working on several things at once usually means your work trips over itself: two dev servers both want port 3000, and an `oc login` for one task quietly switches the cluster under another. worktree gives every worktree its own environment, so you don't have to work that way.

- **A reserved port range.** Each worktree gets 10 ports of its own, such as `4020-4029`, in `$WORKTREE_PORTS`. Point your dev servers at them and you can run the app from three branches side by side.
- **Its own kubeconfig.** Each worktree gets its own `$KUBECONFIG`, which starts as a copy of your current one. Logging in from one worktree logs in *that* worktree only, so one PR can be on a dev cluster while another is on staging.
- **Set automatically.** The shell hook installed by `worktree setup` exports both whenever you `cd` into a worktree. `worktree cd <name>` takes you there by directory name or branch, from anywhere.
- **See what's running where.** The web UI shows, live, which ports each worktree's processes are listening on. That shows up on its card on the home page and on its Environment tab. A port outside the worktree's range is flagged in red, since that's where conflicts come from. The Environment tab also shows which cluster, user and namespace the worktree's kubeconfig points at.

```console
$ cd ~/.worktrees/my-app/feature-a && echo $WORKTREE_PORTS $KUBECONFIG
4020-4029 /Users/you/.kube/config-my-app-feature-a

$ cd ~/.worktrees/my-app/pr-1234 && echo $WORKTREE_PORTS $KUBECONFIG
4030-4039 /Users/you/.kube/config-my-app-pr-1234
```

To start a dev server on the first port in the range:

```bash
PORT=${WORKTREE_PORTS%-*} npm run dev
```

![A worktree's Environment tab: variables, listening ports and kubeconfig](docs/images/environment.png)
<!-- SCREENSHOT TODO: environment.png — dark mode. A worktree's Environment tab: variables, the Network column with a listening port (ideally one red, out-of-range), and the Kubeconfig section. -->

`worktree ports --listening` shows the same thing in the terminal.

## The web UI

`worktree ui` serves the web UI from the same single binary. There's nothing else to install. It shows the same data the CLI works with, and stays live: a background loop polls every followed PR, Jira issue and Slack thread and pushes updates to the browser as they happen.

### Everything at a glance

![Home page](docs/images/home.png)
<!-- SCREENSHOT TODO: home.png — dark mode. Home page: worktree cards on the left, Activity feed on the right; the Resources tab could be shown instead if the hero already covers this. -->

The home page lists every worktree as a card. Each card shows its repo and branch, its cmux workspace if it has one, and the resources it's about, each with a status icon, a reference like `#1234` or `PROJ-56`, and who owns it.

Beside the cards, the **Activity** feed merges events from every followed PR, Jira issue and Slack thread, newest first. Each event is tagged with the worktrees it belongs to. You can filter by source and event type, show only unread events, or show only humans: bot activity is marked with a robot. Open an event for its details. When someone edits a PR or Jira description, the details show exactly what changed as a diff, down to the words. The **Resources** tab lists everything you follow across all worktrees. Hover a resource and the worktrees that follow it light up, and the other way around.

### Recent worktrees, a click away

Once you've visited two or more worktrees, a strip of them appears above the page, and a pinned one keeps it there on its own. Each one is headed by its cmux workspace and name, with its unread count, and clicking it takes you there. A worktree's place in the strip is its own: opening one focuses its entry rather than repurposing another, and clicking an entry never moves it out from under the pointer. Pin the ones you keep coming back to, close the ones you don't, and drag to reorder. It remembers per window, so two windows can hold different sets, and pins outlive the session. In the mac app, Cmd+1 through Cmd+9 jump straight to a tab and Ctrl+Tab rotates through them (a browser keeps those keys for its own tabs); hold Cmd and each tab shows its number, in place of its buttons so nothing moves.

### One worktree, one page

![Worktree detail page with a PR selected](docs/images/worktree-detail.png)
<!-- SCREENSHOT TODO: worktree-detail.png — dark mode. Worktree page with a PR selected: its activity and its Linked Resources tab. -->

Open a worktree to see only its world: its resources, their activity, its notes, its tasks and its environment.

- **Focus on one resource.** Select a PR or Jira issue to narrow the activity to it. You can rename resources, reorder them, and mark each one *Focus* (what this worktree is for) or *Related* (followed for context).
- **Slack threads render inline.** Read a thread, reply (with @-mention, channel and emoji autocomplete), react, and mark it read when you choose. Looking at a thread never marks it read.
- **Linked Resources.** Shows what a PR, issue or thread links to, including the Jira issue hierarchy, so you can follow it with one click.
- **Any web page can be a resource.** Follow a design doc or dashboard alongside your PRs, and it opens in place.
- **Notes.** Free text that saves as you type. Notes can sync both ways with the cmux workspace's description, so you can jot a line from cmux and see it in the UI. When both sides change at once, both edits are kept and nothing is lost.

![A Slack thread rendered inline](docs/images/slack-thread.png)
<!-- SCREENSHOT TODO: slack-thread.png — dark mode. A Slack thread selected on a worktree page, composer visible. Synthetic content only. -->

### Never miss an update

- **Unread is tracked per resource**, so a reply to a PR shows up as unread on every worktree that follows it, and clears everywhere once you've read it. Mark a single event read or unread, or everything read at once, and undo any of them. Or filter down to just what's unread.
- **Desktop notifications** are opt-in, for a whole worktree or for individual resources. They're delivered through cmux when it's available, or by the browser otherwise. You can also set a command of your own to run for each notification.
- **Conflicts are news.** When any PR you follow develops merge conflicts, a *Needs rebase* event arrives, so you can rebase it yourself or tell its author.
- **Your own activity is never news.** Your comments, edits and messages don't count as unread or notify you. Bot edits to PR and issue descriptions, like auto-generated summaries, appear in the feed but never count as unread either.
- **The browser tab shows unread too.** The title carries a count and the icon shows a dot, so a background tab still tells you something arrived. In cmux, a 📬 appears in front of the title of any workspace with unread activity.

<!-- SCREENSHOT TODO: notifications.png — dark mode. A worktree card or resource with unread badges and the notify toggles open. -->

### Tasks: what to do next, next to what it's about

![Task list](docs/images/tasks.png)
<!-- SCREENSHOT TODO: tasks.png — dark mode. A task list with a starred group, a blocked task and priority marks. -->

Tasks are to-dos that live with the context they're about. Link a task to a worktree, a PR, a Jira issue or a Slack thread. Then, whenever you're looking at that worktree or resource, its tasks are right beside its activity. The home page lists every task in one hand-ordered list, and each task's links take you straight to the worktree or resource it's about.

- **Quick add** from any task list, or turn an event or a Slack message into a task with **＋ task**. Focusing it (the task panel's **+ Add task** jumps there) reveals a star, a status and a priority: pick *In progress* to create a task you have already started. On a worktree's page with a resource selected, the worktree's task list stays in place, the selected resource's tasks are highlighted, and quick add links new tasks to that resource.
- **Drag to reorder.** Dragging also stars a task or changes its priority, depending on where you drop it. In-progress and starred tasks can be pinned to the top.
- **The detail view** holds a description, subtasks, links, the events the task came from, and its full history. Open any entry for its details.
- **Log work** on a task as you go. Log entries join its history, and you can edit or delete them later.
- **Unread per task.** A task's unread count combines its own activity with that of the resources linked to it, so a task lights up when something it depends on moves. You can mark it all read from the task.
- **Blockers** can be another task, a PR, a Jira issue or anything you type. A task blocker clears when that task is done, and a PR or Jira blocker clears when the PR merges or closes or the issue reaches Done. You get an *Unblocked* notification when that happens.
- **Undo** is offered for every state change, checked subtask, delete and mark-read.
- **Built for agents too.** `worktree tasks … --json` lets AI agents read and update the same list. Their changes are recorded as an agent's and can notify you, and an agent can't undo something you did.

![Task detail](docs/images/task-modal.png)
<!-- SCREENSHOT TODO: task-modal.png — dark mode. Task detail with subtasks, links and a PR blocker. -->

### Find anything

Search filters the page you're on as you type. On the home page it narrows worktrees, activity, resources and tasks together. On a worktree page it stays within that worktree. Suggestions show what each match is and why it matched, and the query lives in the URL, so Back and reload keep it. On the home page, **Include archived** reaches resources and tasks that no worktree follows any more. The same search is available from the terminal as `worktree search`, for scripts and agents.

<!-- SCREENSHOT TODO: search.png — dark mode. Home page narrowed by a search, suggestions open. -->

### Review code, yours or theirs

![Diff view with a local review comment and a PR review thread](docs/images/diff-view.png)
<!-- SCREENSHOT TODO: diff-view.png — dark mode. Diff view showing a local review comment and a PR review thread inline. -->

Each worktree's **Code** tab shows its git state (merge base, ahead/behind, tracking branch, uncommitted changes) and the files changed. When the worktree has a PR checked out, the merge base comes from the PR's own base branch, so your local diff matches the PR on GitHub. That PR is also marked as *checked out here* among the worktree's resources. **Review changes** opens a full diff view with a file tree. You can compare against the merge base or the tracking branch, and pick any range of commits, with or without uncommitted changes. The same view serves two purposes:

- **Review your own changes, or an agent's.** Leave comments on any line of your local diff. They stay attached to the code they're about as it changes, and are flagged when it's gone. **Copy comments for agent** turns them all into one prompt to hand to a coding agent.
- **Review a PR.** The PR's review threads appear inline in the same diff, with unread markers on new replies. Reply, comment on a line, and start and submit a review on GitHub without leaving the page.

**Open in editor** opens the worktree, or the file you're looking at in the diff, in your editor.

<!-- SCREENSHOT TODO: code-tab.png — dark mode. The Code tab: git summary and files changed. -->

### Works with cmux

When `worktree ui` runs inside [cmux](https://cmux.com/), the two work together:

- **Workspaces on every card.** Each worktree card is headed by its cmux workspace's name and color, with a button to jump to its terminals, or to create a workspace if it has none.
- **Sync with cmux.** The ⇄ button next to Settings keeps the tab and cmux on the same worktree, both ways: switch workspaces in cmux and the tab follows, open a worktree in the tab and cmux switches to its workspace. Hover the button for what it's doing right now; it turns yellow when cmux is on a workspace that has no worktree, so a tab that didn't move reads as deliberate rather than broken.
- **The cmux tab** on a worktree's page draws its workspace's pane layout. You can focus, close, move and rename tabs from there, and hover a tab to peek at its screen.

![cmux tab](docs/images/cmux.png)
<!-- SCREENSHOT TODO: cmux.png — dark mode. A worktree's cmux tab: pane diagram with a tab peek open. -->

### As a mac app (macOS)

![The mac app's dropdown showing Activity and Tasks](docs/images/menubar.png)
<!-- SCREENSHOT TODO: menubar.png — dark mode. The menu bar icon with its dropdown open on the Activity tab (or Tasks). -->

On a Mac, setup can install a small mac app. It keeps your activity feed and task list one click away, without a browser tab.

- **Unread at a glance.** The icon blinks blue while anything is unread.
- **Activity and Tasks in a dropdown.** Click the icon for both, with search. Task and event details open right in the dropdown.
- **Side by side or tabbed.** Show Activity and Tasks as two columns, or one at a time.
- **Fits your screen.** Drag the dropdown's corner to resize it, and it remembers a size for each view.
- **The full UI in its own window.** "Open full UI" opens the whole web UI in a window the app owns, signed in already, with Back, Forward, Reload, **Open in browser** and **Sync with cmux** in its toolbar. Cmd+N gives another window, Cmd+W closes one, and closing the last leaves the icon where it is.
- **No new tab every time.** Opening the full UI from the menu bar goes to the window you used last rather than piling up near-identical browser tabs. Links to a PR, Jira issue or Slack thread still open in your real browser.
- **Optionally starts at login.** Right-click the icon for that and its other options.

![The mac app's full window](docs/images/mac-window.png)
<!-- SCREENSHOT TODO: mac-window.png — dark mode. The app's full window on a worktree page, its toolbar (Back, Forward, Reload, Open in browser, Sync with cmux) visible, with the Dock icon present. -->

The app is built on your machine from source embedded in worktree, so it needs `swiftc` (Xcode Command Line Tools), and `worktree ui` must be running. Run `worktree setup` interactively to install it, and setup rebuilds it whenever an update changes it. See the [setup guide](docs/setup.md#the-mac-app) for details.

### From your phone

`worktree setup` can turn on HTTPS access from your other devices. It finds this machine's `.local` name and LAN address and issues a certificate from a CA that can't sign anything else. Install that CA on your phone and you can reach the UI at `https://<your-mac>.local:8476`. The layout adapts to narrow screens. Every browser has to log in with the UI password, and **Settings → Devices** lets you log out any of them.

<!-- SCREENSHOT TODO: mobile.png — dark mode. The home page at phone width. -->

### Settings

Every setting can be edited in the UI's **Settings** window, including the GitHub, Jira and Slack credentials, notifications, remote access and devices. Each service can be switched off, and a service that's off is never contacted. Buttons at the top right of every page refresh the data now, open **Watcher logs** (what the background polling has been doing, which turns red when a service is failing), and open Settings.

## Built for AI agents

The CLI is designed for AI coding agents as much as for you.

- **An agent skill.** `worktree setup` offers to install worktree's skills for AI agents, linked into `~/.agents/skills` (read by Codex and pi) and Claude Code's skills directory. The main skill teaches an agent to use worktree. With it installed, an agent can answer *"what needs my attention?"*, *"what happened on my PRs today?"* or *"which worktrees can I clean up?"* from your local data. It doesn't make changes without your say-so. For an agent without the skill, `worktree agent-help` prints the same text.
- **Loose questions, answered from your data.** Ask *"which PR was the one about deployment status events?"* or *"find the Slack thread that discussed RHOAIENG-1234"* and the agent runs `worktree search` over your local data, then lists the candidates it found. It reads a Slack thread's messages (`worktree slack thread --messages`) only after you say which one, since reading threads eagerly would burn through its context. By default `worktree slack thread` gives just a summary: who started it, how many replies, which worktrees follow it.
- **`worktree attention`** lists what deserves a look, most important first:
  - resources with unread activity
  - PRs where your review is requested, changes are requested or CI is failing
  - your own PRs that need a rebase
  - Jira issues assigned to you
  - unread Slack messages that mention you
  - PRs with your draft review comments still waiting
  - tasks that are due soon or were just unblocked

  It reports facts, and you or the agent decide what needs a reply.
- **Fast, safe reads.** `status`, `attention`, `activity`, `unread`, `list`, `info` and the other read commands read the local database directly. They need no server and no login, never write anything, and never contact GitHub, Jira or Slack (the few that do say so). `worktree status` shows whether the data is fresh and why it isn't.
- **Predictable output.** Every `--json` output is an object with a `schema_version`. Exit codes are consistent: 0 for success, 1 for nothing found, 2 for an error. Nothing prints ANSI colors when piped.
- **Agent changes are labelled.** Agent changes to tasks are recorded as the agent's, and can notify you. The agent sees your notes, your draft review comments and the PR's review threads, so it can pick up where you left off.

**→ [CLI reference: for scripts and AI agents](docs/cli.md#for-scripts-and-ai-agents)**

## Creating worktrees

`worktree add` (or **New worktree** in the UI) works out what you passed:

| Argument | Creates |
|---|---|
| `my-feature` | A worktree on a new branch from the current HEAD (offering to `git pull` first) |
| `1234` | A worktree for PR #1234 in the current repo |
| `https://github.com/org/repo/pull/1234` | A worktree for that PR, from your local clone of that repo |
| `https://your-org.atlassian.net/browse/PROJ-56` | A worktree whose branch is named after the issue key |

For a PR, worktree finds your local clone of the PR's repo and checks out the PR's branch. It picks the right remote by URL, not by name, so fork setups with `origin` and `upstream` work. Every new worktree:

1. lives under `~/.worktrees/<repo>/<name>`
2. gets its own port range and kubeconfig (see [above](#every-worktree-is-its-own-environment))
3. follows its PR and any Jira issues detected from the PR title, body and branch name
4. can copy your gitignored dotfiles (`.env.local` and the like) from the main checkout
5. opens in a new cmux workspace, if you ran the command from a cmux pane. That workspace has the PR, its Jira issues and the worktree's UI page as browser tabs, plus terminals for working and for `worktree info`. Outside cmux, worktree prints the commands to enter the new worktree instead: a plain `cd`, or the shorter `wt cd <name>`.

`worktree delete` removes the worktree and its port range, kubeconfig and records. In the UI, you confirm by typing the worktree's name.

In the UI, creating and deleting worktrees run as **background jobs**:
- You can close the modal and keep working. Progress shows as a toast in every open tab, and a question a job needs answered (such as reusing an existing branch) waits there for you.
- The server won't stop while a job is running, and `make install` asks before stopping a busy server.

## The CLI

The CLI covers everything the UI does with worktrees, resources and tasks, and every read command has `--json` output for scripts and [AI agents](#built-for-ai-agents).

| Command | What it does |
|---|---|
| `worktree add <branch \| PR \| URL>` | Create a worktree |
| `worktree list` | List worktrees (marking any open in cmux) |
| `worktree cd [name]` | Jump to a worktree by directory name or branch (no name: back to the main checkout) |
| `worktree info [path]` | Show a worktree's environment and resources |
| `worktree open [--github \| --jira]` | Open the worktree in your editor, or its PR or Jira issue in the browser |
| `worktree delete [path]` | Remove a worktree and clean up after it |
| `worktree resources add <url>` | Follow a PR, Jira issue, Slack thread or web page from the current worktree |
| `worktree tasks add <title>` | Add a task, linked to the current worktree |
| `worktree tasks list` | List the current worktree's open tasks |
| `worktree attention` | What deserves your attention, most important first |
| `worktree activity [--since 24h]` | Recent activity across your worktrees |
| `worktree search <terms…>` | Search worktrees, resources, tasks and activity, as the UI's search bar does |
| `worktree slack thread <url \| name>` | Summarize a followed Slack thread from the local cache (`--messages` for the messages) |
| `worktree status` | Whether the UI is running and the data is fresh |
| `worktree ui` | Start the web UI |
| `worktree setup` | Configure (or re-check) everything |

**→ [Full CLI reference](docs/cli.md)**, including every `tasks` and `resources` subcommand, the JSON output formats and agent usage.

## Integrations

| Service | What it enables |
|---|---|
| **GitHub** | PR status and activity, review threads in the diff view, writing to PRs, creating a worktree from a PR |
| **Jira** | Issue status and activity, detecting issue keys, the issue hierarchy in Linked Resources |
| **Slack** | Threads as resources, read and answered inline, with unread mirrored from Slack |
| **[cmux](https://cmux.com/)** | Workspaces for worktrees, two-way sync, the cmux tab, notifications, 📬 on workspace titles |

All of them are optional, and `worktree setup` connects each one. The GitHub token can be taken from the GitHub CLI if you're logged in to it. The Slack session is captured by logging in through a browser that setup opens. You can also enter them in the UI's Settings. Credentials live in `~/.config/worktree/watcher-auth.yaml` (mode `0600`), worktree's own file.

> **Slack security note:** worktree uses your own Slack session (token and cookie), not an app token. Treat it like a password.

worktree also works with [agent-handler](https://github.com/mturley/agent-handler), which follows a worktree's resources when an AI agent session starts in it. Neither tool needs the other.

## Configuration

`worktree setup` writes `~/.config/worktree/config.yaml`, and the UI's Settings window edits it. You rarely need to touch the file directly. **→ [Configuration reference](docs/configuration.md)**

## Development

```bash
make build    # build the UI (ui/) and the Go binary (bin/worktree), with the UI embedded
make dev      # Go API + Vite dev server with hot reload (uses mprocs if installed)
make test     # go test ./...
make macapp   # build the mac app into bin/
```

The frontend is React with [Mantine](https://mantine.dev/), built with Vite. The backend is Go with SQLite. The mac app is a small Swift app, built with plain `swiftc`, that hosts the UI's `/mini` page. GitHub, Jira and Slack polling comes from the [watcher](https://github.com/mturley/watcher) library. [`docs/web-ui-architecture.md`](docs/web-ui-architecture.md) maps the web UI's backend, API and frontend.

## License

CC0 1.0 Universal — public domain dedication.

---

¹ `wt` is a symlink to `worktree`, so every command in this README works as `wt <command>` too.
