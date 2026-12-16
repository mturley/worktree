package cmd

import (
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/mturley/worktree/internal/cmux"
	"github.com/mturley/worktree/internal/config"
	wdb "github.com/mturley/worktree/internal/db"
	"github.com/mturley/worktree/internal/dotfiles"
	"github.com/mturley/worktree/internal/env"
	"github.com/mturley/worktree/internal/gitutil"
	"github.com/mturley/worktree/internal/jira"
	"github.com/mturley/worktree/internal/ports"
	"github.com/mturley/worktree/internal/resources"
	"github.com/mturley/worktree/internal/setup"
	"github.com/mturley/worktree/internal/ui"
	"github.com/mturley/worktree/internal/worktreedel"
	"github.com/mturley/worktree/internal/worktreenew"
	"github.com/spf13/cobra"
	"golang.org/x/term"
)

var rootCmd = &cobra.Command{
	Use:   "worktree",
	Short: "CLI and web UI for managing git worktrees",
	Long:  "CLI and web UI for managing git worktrees with GitHub/Jira/Slack integration and optional cmux support.",
	Args:  cobra.NoArgs,
	RunE:  runRoot,
	// exitCode prints every error once, and a failing command's usage is noise
	// around it. A subcommand inherits neither: cobra checks each flag on the
	// command that ran and on the root.
	SilenceErrors: true,
	SilenceUsage:  true,
	// URL classification is a pure function used all over (resourceurl,
	// add, the web UI), so the config it depends on is installed once here
	// rather than read on every call. A missing or unreadable config just
	// means no aliases.
	PersistentPreRun: func(cmd *cobra.Command, args []string) {
		applyColor()
		if cfg, err := config.Load(); err == nil {
			jira.SetAliasHosts(cfg.Jira.AliasHosts)
		}
	},
}

// asAgent is the root --as-agent flag: the caller is an agent. Only tasks
// record it (as the actor); every other write accepts it and ignores it.
var asAgent bool

// Execute runs the CLI and returns the process exit code: 0 on success, 1
// when a command returned ErrNothingFound (nothing is printed), 2 for any
// other error (printed to stderr).
func Execute() int {
	// Here as well as in PersistentPreRun, which cobra skips for --help and
	// for flag errors.
	applyColor()
	return exitCode(rootCmd.Execute(), os.Stderr)
}

// applyColor decides whether output may carry ANSI codes.
func applyColor() {
	ui.SetColor(ui.ColorWanted(term.IsTerminal(int(os.Stdout.Fd())), os.Getenv))
}

func exitCode(err error, stderr io.Writer) int {
	switch {
	case err == nil:
		return 0
	case errors.Is(err, ErrNothingFound):
		return 1
	case errors.Is(err, ErrPrinted):
		// The command already printed its result; the message goes to stderr.
		fmt.Fprintln(stderr, err)
		return 2
	default:
		fmt.Fprintln(stderr, err)
		return 2
	}
}

func init() {
	rootCmd.PersistentFlags().BoolVar(&asAgent, "as-agent", false, "mark this call as made by an agent (tasks record it as the actor)")
	rootCmd.AddGroup(
		&cobra.Group{ID: "worktree", Title: "Worktree commands:"},
		&cobra.Group{ID: "integration", Title: "Integrations:"},
		&cobra.Group{ID: "admin", Title: "Admin:"},
	)

	// `worktree --help` ends with setup's getting-started tips. Root only:
	// subcommands inherit this help func and keep cobra's help as is.
	defaultHelp = rootCmd.HelpFunc()
	rootCmd.SetHelpFunc(func(c *cobra.Command, args []string) {
		defaultHelp(c, args)
		if c != rootCmd {
			return
		}
		// A config that fails to load still gets the tips, minus the phone
		// address; the command the user runs next reports the error.
		cfg, _ := config.Load()
		fmt.Fprint(c.OutOrStdout(), "\n"+setup.GettingStarted(ui.ShortPath(config.ConfigPath()), cfg.UI, ui.ColorEnabled()))
	})
}

// defaultHelp is cobra's own help, without the tips: bare `worktree` shows it
// above the current worktree's info, where the tips would be noise.
var defaultHelp func(*cobra.Command, []string)

var globalWebFS embed.FS

// SetWebFS receives the embedded web UI assets from main.
func SetWebFS(f embed.FS) { globalWebFS = f }

func runRoot(cmd *cobra.Command, args []string) error {
	defaultHelp(cmd, args)
	fmt.Println()
	fmt.Println(ui.Dim("─────────────────────────────────────────"))
	fmt.Println()
	runInfo(cmd, args)
	return nil
}

func handlePR(owner, repo string, number int) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	repoRoot, err := findRepoForPR(cfg, owner, repo)
	if err != nil {
		return err
	}
	return runCreate(fmt.Sprintf("https://github.com/%s/%s/pull/%d", owner, repo, number), repoRoot)
}

func handlePRNumber(arg string) error {
	number, _ := strconv.Atoi(arg)
	repoRoot, err := findRepoRoot()
	if err != nil {
		return fmt.Errorf("not in a git repo (needed to determine which repo's PR to fetch): %w", err)
	}

	slug := gitutil.RepoSlug(repoRoot)
	parts := strings.SplitN(slug, "/", 2)
	if len(parts) != 2 {
		return fmt.Errorf("cannot determine repo owner/name from remotes")
	}

	return handlePR(parts[0], parts[1], number)
}

func handleJiraURL(url string) error {
	key, ok := jira.ParseJiraURL(url)
	if !ok {
		return fmt.Errorf("could not parse Jira issue key from URL: %s", url)
	}
	return handleJiraIssue(key, url)
}

func handleJiraIssue(key, url string) error {
	repoRoot, err := findRepoRoot()
	if err != nil {
		return fmt.Errorf("not in a git repo: %w", err)
	}
	if url == "" {
		url = jira.ConfiguredIssueURL(key)
	}
	if url == "" {
		// No Jira host configured: the bare key still names the issue.
		url = key
	}
	return runCreate(url, repoRoot)
}

func handleBranch(branchName string) error {
	repoRoot, err := findRepoRoot()
	if err != nil {
		return fmt.Errorf("not in a git repo: %w", err)
	}
	return runCreate(branchName, repoRoot)
}

// runCreate drives the shared creation runner, keeping the CLI's existing
// output. Confirmations are answered by re-running with the flag set — the
// same replay the web UI performs, so both surfaces exercise one code path.
func runCreate(input, repoRoot string) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	conn, err := wdb.Open()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Warning: failed to open worktree db: %v\n", err)
	} else {
		defer conn.Close()
	}

	opts := worktreenew.Options{
		Input:        input,
		RepoRoot:     repoRoot,
		Pull:         ui.ConfirmDefault("git pull before creating worktree?", true),
		CopyDotfiles: confirmDotfiles(repoRoot),
	}
	// A PR or Jira input names a resource, not a branch, so offer the derived
	// branch name for editing. Empty means the input is the branch already.
	def, err := worktreenew.DefaultBranch(cfg, input, repoRoot)
	if err != nil {
		return err
	}
	if def != "" {
		opts.Branch = ui.PromptLineDefault("  Branch name", def)
	}

	var printer stepPrinter
	for {
		res := worktreenew.Run(conn, cfg, opts, printer.observe)
		// A run that stops on a confirmation leaves create_worktree pending,
		// so its spinner is still turning; the question must not be asked
		// underneath it.
		printer.clear()
		if res.Err != nil {
			return res.Err
		}
		if res.Confirm == nil {
			fmt.Printf("\n%s Worktree ready at %s\n", ui.Green("✓"), ui.ShortPath(res.Path))
			printWorktreeEnv(conn, repoRoot, res)
			opened, err := offerCmuxAfterCreate(conn, cfg, res)
			if err != nil {
				return err
			}
			// Nothing moved the user anywhere, so tell them how to get there
			// themselves: a binary cannot cd its parent shell.
			if !opened {
				fmt.Print(cdHint(res.Path))
			}
			return nil
		}

		c := res.Confirm
		var agreed bool
		switch c.Key {
		case worktreenew.ConfirmReuseBranch:
			fmt.Printf("  Branch %s already exists\n", ui.Yellow(c.Branch))
			agreed = ui.Confirm("  Reuse this branch?")
		case worktreenew.ConfirmResetToPR:
			fmt.Printf("  %s Local (%s) differs from PR latest (%s)\n",
				ui.Yellow("!"), shortSHA(c.LocalHead), shortSHA(c.RemoteHead))
			agreed = ui.Confirm("  Reset to the PR's latest commit?")
		}
		if !answerConfirm(c, agreed, &opts) {
			fmt.Println("Aborted.")
			return nil
		}
	}
}

// answerConfirm records the user's answer to a pending confirmation in opts,
// and reports whether the loop should replay the run.
//
// It is a function of its own so the one asymmetry between the two questions
// is testable without a terminal: declining "reuse this branch?" aborts,
// because nothing has been created yet, but declining "reset to the PR's
// latest commit?" must NOT. By that point gitutil has already created the
// worktree directory, so returning would strand it: on disk, unregistered,
// holding no port range, invisible to the tool. DeclineReset carries the "no"
// into the replay, the runner skips the reset, and the run finalizes a
// worktree that is perfectly usable at its current commit.
func answerConfirm(c *worktreenew.Confirm, agreed bool, opts *worktreenew.Options) (proceed bool) {
	switch c.Key {
	case worktreenew.ConfirmReuseBranch:
		if !agreed {
			return false
		}
		opts.ReuseBranch = true
	case worktreenew.ConfirmResetToPR:
		if !agreed {
			opts.DeclineReset = true
			return true
		}
		opts.ResetToPR = true
	}
	return true
}

// stepPrinter renders a runner's steps with the spinner the CLI has always
// shown while git and the network work. The runners (worktreenew, worktreedel)
// report `pending` when a step starts and its outcome when it ends, so the
// spinner starts and stops here — the runners themselves never print, because
// an HTTP request drives the same code.
type stepPrinter struct {
	active *ui.Spinner
}

func (p *stepPrinter) observe(s worktreenew.Step) {
	p.show(string(s.Status), s.Label, s.Detail)
}

// observeDelete renders a worktreedel step. Its details are mostly absolute
// paths, which read better home-relative.
func (p *stepPrinter) observeDelete(s worktreedel.Step) {
	p.show(string(s.Status), s.Label, ui.ShortPath(s.Detail))
}

// show takes the status as a plain string because both runners' Status types
// share the same values; one switch keeps create and delete looking alike.
func (p *stepPrinter) show(status, label, detail string) {
	switch status {
	case "pending":
		p.clear()
		msg := label
		if detail != "" {
			msg += ": " + ui.Dim(detail)
		}
		p.active = ui.StartSpinner(msg)
	case "done":
		line := fmt.Sprintf("  %s %s", ui.Green("✓"), label)
		if detail != "" {
			line += ": " + ui.Dim(detail)
		}
		p.finish(line)
	case "skipped":
		// Skipped steps stay visible but quiet: this is what replaces the old
		// "→ Reusing existing worktree at …" line, which otherwise vanished
		// and made reuse look identical to a fresh create.
		line := "  → " + label
		if detail != "" {
			line += " (" + detail + ")"
		}
		p.finish(ui.Dim(line))
	case "failed":
		// Warnings keep going to stderr, as they did before the runner
		// existed; the spinner line is cleared first so they land clean.
		p.clear()
		fmt.Fprintf(os.Stderr, "  %s %s: %s\n", ui.Yellow("!"), label, detail)
	default:
		// needs_force (delete only): the caller explains it and asks, so the
		// spinner just has to be gone before that.
		p.clear()
	}
}

// finish stops any running spinner with line as its result, or prints line
// outright when no spinner is turning.
func (p *stepPrinter) finish(line string) {
	if p.active != nil {
		p.active.Stop(line)
		p.active = nil
		return
	}
	fmt.Println(line)
}

// clear stops any running spinner without printing a result line.
func (p *stepPrinter) clear() {
	if p.active != nil {
		p.active.Stop("")
		p.active = nil
	}
}

// printWorktreeEnv reproduces the environment summary the CLI has always
// printed after creating a worktree. The runner allocates the port range, so
// the range is read back rather than allocated again.
func printWorktreeEnv(conn *sql.DB, repoRoot string, res worktreenew.Result) {
	mainRoot := gitutil.MainRoot(repoRoot)
	if mainRoot == "" {
		mainRoot = repoRoot
	}
	wtName := filepath.Base(res.Path)
	kubePath := env.KubeconfigPath(filepath.Base(mainRoot), wtName)

	portRange := "unassigned"
	if conn != nil {
		if alloc, ok, err := ports.Lookup(conn, wtName); err == nil && ok {
			portRange = alloc.Range()
		}
	}

	fmt.Printf("\n  %s\n", ui.Dim("Environment (via eval \"$(worktree env)\"):"))
	fmt.Printf("    WORKTREE_PATH  = %s\n", ui.ShortPath(res.Path))
	fmt.Printf("    WORKTREE_TITLE = wt %s\n", res.Branch)
	fmt.Printf("    WORKTREE_PORTS = %s\n", portRange)
	fmt.Printf("    KUBECONFIG     = %s\n\n", ui.ShortPath(kubePath))
}

// offerCmuxAfterCreate opens a cmux workspace for the new worktree when the
// user is in a cmux pane and wants one. It reports whether a workspace was
// opened, which is also the answer to "has the user been taken to the new
// worktree?" — the caller prints a cd hint when they have not.
//
// It asks first, defaulting to yes. Without the question the first thing the
// user was asked was the workspace's name, so there was no way to decline:
// an "n" meant for "no thanks" became a workspace called "n". Nobody at the
// terminal means nobody to answer the name, group and color questions either,
// so a non-interactive run skips the step rather than guess.
//
// The gate is InPane, not IsAvailable: offering to move the user's pane only
// makes sense when the pane is cmux's to move.
func offerCmuxAfterCreate(conn *sql.DB, cfg config.Config, res worktreenew.Result) (bool, error) {
	if !cmux.InPane() || !ui.StdinIsTerminal() {
		return false, nil
	}
	fmt.Println()
	if !ui.ConfirmDefault("  Open a cmux workspace for it?", true) {
		return false, nil
	}
	return openCmuxWorkspace(conn, cfg, res.Path, res.Branch)
}

// cdHint renders the commands that move the user into the new worktree:
// a plain cd, and the shorter `wt cd <dir name>` (which needs the shell
// function from `worktree setup`).
//
// ShortPath keeps it readable without making it unusable: the "~" it
// substitutes is expanded by every shell that would run the line.
func cdHint(path string) string {
	return fmt.Sprintf("\n  To enter it:\n    %s\n  or:\n    %s\n",
		ui.Bold("cd "+ui.ShortPath(path)), ui.Bold("wt cd "+filepath.Base(path)))
}

func shortSHA(sha string) string {
	if len(sha) > 8 {
		return sha[:8]
	}
	return sha
}

// openCmuxWorkspace switches to or creates the worktree's cmux workspace,
// reporting whether the user ended up in one.
func openCmuxWorkspace(conn *sql.DB, cfg config.Config, wtPath, branch string) (bool, error) {
	existing, err := cmux.FindByDirectory(wtPath)
	if err == nil && existing != nil {
		fmt.Printf("%s Switching to existing cmux workspace %s\n", ui.Cyan("→"), existing.DisplayTitle())
		if err := cmux.SelectWorkspace(existing.Ref); err != nil {
			return false, err
		}
		return true, nil
	}

	var res []resources.Resource
	if conn != nil {
		res, _ = resources.Load(conn, wtPath)
	}
	// With ui.cmux_ui_tab_disabled set, an empty uiURL makes BuildLayout put a
	// plain (unpinned) terminal where the pinned worktree UI browser tab
	// would go.
	uiURL := ""
	if !cfg.UI.CmuxUITabDisabled {
		uiURL = runningUIDetailURL(conn, wtPath)
	}
	urls := buildWorkspaceURLs(res)

	defaultTitle := fmt.Sprintf("wt %s", branch)
	title := ui.PromptLineDefault("  Workspace name", defaultTitle)

	groupRef := promptCmuxGroup()
	color := promptCmuxColor()

	layout := cmux.BuildLayout(uiURL, urls)

	opts := cmux.NewWorkspaceOptions{
		Name:     title,
		Cwd:      wtPath,
		Focus:    true,
		GroupRef: groupRef,
	}
	if layout != "" {
		opts.Layout = layout
	}

	ref, err := cmux.NewWorkspace(opts)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Warning: failed to create cmux workspace: %v\n", err)
		return false, nil
	}

	if color != "" {
		cmux.SetWorkspaceColor(ref, color)
	}
	fmt.Printf("%s Created cmux workspace %s\n", ui.Green("✓"), ref)

	// Pin the worktree UI / GitHub / Jira tabs (every URL we laid out, in both
	// panes) so they survive the close-others/close-right tab actions, then
	// land each browser pane on its first tab.
	if uiURL != "" || len(urls) > 0 {
		cmux.PinBrowserTabs(ref)
		cmux.FocusFirstBrowserTab(ref)
	}
	return true, nil
}

// buildWorkspaceURLs orders the browser tabs of a new cmux workspace's
// top-right pane: GitHub PRs first, then the primary Jira issues. (The
// running worktree UI gets the left-hand pane to itself, so it is not part of
// this list.) Resources with no URL, and Jira issues merely
// related to the worktree, are skipped.
func buildWorkspaceURLs(res []resources.Resource) []string {
	var urls []string
	for _, r := range resources.OfType(res, "pr") {
		if r.URL != "" {
			urls = append(urls, r.URL)
		}
	}
	for _, r := range resources.OfType(res, "jira") {
		if !r.Related && r.URL != "" {
			urls = append(urls, r.URL)
		}
	}
	return urls
}

// confirmDotfiles lists the main worktree's gitignored dotfiles and asks
// whether to copy them. The copying itself belongs to the runner (so the web
// UI does it too); only the question stays here.
func confirmDotfiles(repoRoot string) bool {
	mainRoot := gitutil.MainRoot(repoRoot)
	if mainRoot == "" {
		mainRoot = repoRoot
	}
	dfs, err := dotfiles.Discover(mainRoot)
	if err != nil || len(dfs) == 0 {
		return false
	}

	fmt.Printf("\nFound %d gitignored dotfiles in main worktree:\n", len(dfs))
	for _, df := range dfs {
		kind := "file"
		if df.IsDir {
			kind = "dir"
		}
		fmt.Printf("  %s %s\n", ui.Dim(kind), df.Name)
	}
	return ui.Confirm("\nCopy these dotfiles to the new worktree?")
}

func promptCmuxGroup() string {
	groups, err := cmux.ListGroups()
	if err != nil || len(groups) == 0 {
		return ""
	}

	fmt.Println("  Workspace group (Enter for none):")
	for i, g := range groups {
		fmt.Printf("    %s %s\n", ui.Dim(fmt.Sprintf("[%d]", i+1)), g.Name)
	}
	choice := ui.PromptChoiceOptional("  Group", len(groups))
	if choice == 0 {
		return ""
	}
	return groups[choice-1].Ref
}

func promptCmuxColor() string {
	fmt.Println("  Workspace color (Enter for none):")
	for i, c := range cmux.NamedColors {
		fmt.Printf("    %s %s %s\n", ui.Dim(fmt.Sprintf("[%d]", i+1)), cmux.ColorDot(c.Hex), c.Name)
	}
	choice := ui.PromptChoiceOptional("  Color", len(cmux.NamedColors))
	if choice == 0 {
		return ""
	}
	return cmux.NamedColors[choice-1].Name
}

func findRepoRoot() (string, error) {
	dir, err := os.Getwd()
	if err != nil {
		return "", err
	}
	return gitutil.RepoRoot(dir)
}

func findRepoForPR(cfg config.Config, owner, repo string) (string, error) {
	// Try current directory first
	if root, err := findRepoRoot(); err == nil {
		if gitutil.MatchesRemote(root, owner, repo) {
			return root, nil
		}
	}

	return "", fmt.Errorf("cannot find local clone of %s/%s — run this command from inside the repo", owner, repo)
}
