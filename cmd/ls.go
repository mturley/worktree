package cmd

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"

	"github.com/mturley/worktree/internal/cmux"
	wdb "github.com/mturley/worktree/internal/db"
	"github.com/mturley/worktree/internal/registry"
	"github.com/mturley/worktree/internal/ui"
	"github.com/mturley/worktree/internal/webui"
	"github.com/spf13/cobra"
)

var lsCmd = &cobra.Command{
	Use:     "ls",
	Aliases: []string{"list"},
	Short:   "List all managed worktrees",
	GroupID: "worktree",
	RunE:    runLs,
}

var (
	worktreeLsJSON bool
	worktreeLsGit  bool
)

func init() {
	lsCmd.Flags().BoolVar(&worktreeLsJSON, "json", false, "machine-readable JSON output")
	lsCmd.Flags().BoolVar(&worktreeLsGit, "git", false, "with --json, add each on-disk worktree's git state (runs git per worktree)")
	rootCmd.AddCommand(lsCmd)
}

// openInCmux reports, for each path, whether a cmux workspace is open in it.
// Everything is false outside cmux.
func openInCmux(paths []string) map[string]bool {
	out := map[string]bool{}
	if !cmux.IsAvailable() {
		return out
	}
	workspaces, err := cmux.ListWorkspaces()
	if err != nil {
		return out
	}
	for p, hits := range cmux.Match(workspaces, paths) {
		out[p] = len(hits) > 0
	}
	return out
}

// lsWorktreeJSON is one worktrees[] entry of `ls --json`.
type lsWorktreeJSON struct {
	webui.WorktreeSummary
	Name string `json:"name"` // the directory's base name
	// Shadow the summary's own: mapped through resourceItem so updated_at
	// means what it means in every other output.
	FocusResources   []map[string]any `json:"focus_resources"`
	RelatedResources []map[string]any `json:"related_resources"`
	OpenInCmux       bool             `json:"open_in_cmux"`
	Git              *gitState        `json:"git,omitempty"`
}

func runLsJSON(cmd *cobra.Command, conn *sql.DB) error {
	srv, err := headlessServer(conn)
	if err != nil {
		return err
	}
	summaries, err := srv.WorktreeSummaries()
	if err != nil {
		return fmt.Errorf("listing worktrees: %w", err)
	}
	paths := make([]string, 0, len(summaries))
	for _, s := range summaries {
		paths = append(paths, s.Path)
	}
	open := openInCmux(paths)
	out := make([]lsWorktreeJSON, 0, len(summaries))
	for _, s := range summaries {
		meta := metaTimes(conn, s.Path)
		items := func(ds []webui.ResourceDTO) ([]map[string]any, error) {
			out := make([]map[string]any, 0, len(ds))
			for _, d := range ds {
				ri, err := resourceItem(d, meta[[2]string{d.Type, d.ID}])
				if err != nil {
					return nil, err
				}
				out = append(out, ri)
			}
			return out, nil
		}
		focus, err := items(s.FocusResources)
		if err != nil {
			return err
		}
		related, err := items(s.RelatedResources)
		if err != nil {
			return err
		}
		item := lsWorktreeJSON{
			WorktreeSummary:  s,
			Name:             filepath.Base(s.Path),
			FocusResources:   focus,
			RelatedResources: related,
			OpenInCmux:       open[s.Path],
		}
		if worktreeLsGit && s.OnDisk {
			if g, ok := readGitState(s.Path); ok {
				item.Git = &g
			}
		}
		out = append(out, item)
	}
	return printJSON(cmd.OutOrStdout(), map[string]any{"worktrees": out})
}

func runLs(cmd *cobra.Command, args []string) error {
	conn, err := wdb.OpenRead()
	if err != nil {
		return err
	}
	defer conn.Close()

	if worktreeLsJSON {
		return runLsJSON(cmd, conn)
	}

	entries, err := registry.List(conn)
	if err != nil {
		return fmt.Errorf("listing worktrees: %w", err)
	}
	if len(entries) == 0 {
		fmt.Println("No worktrees managed by worktree yet. Create one with `worktree add`.")
		return nil
	}

	paths := make([]string, 0, len(entries))
	for _, e := range entries {
		paths = append(paths, e.Path)
	}
	cmuxDirs := openInCmux(paths)

	currentRepo := ""
	n := 0
	for _, e := range entries {
		if e.Repo != currentRepo {
			fmt.Printf("\n%s\n", ui.Bold(e.Repo))
			currentRepo = e.Repo
		}
		n++
		missing := ""
		if _, statErr := os.Stat(e.Path); os.IsNotExist(statErr) {
			missing = " " + ui.Red("(missing)")
		}
		cmuxMarker := ""
		if cmuxDirs[e.Path] {
			cmuxMarker = " " + ui.Green("[open]")
		}
		branch := e.Branch
		if branch == "" {
			branch = "(no branch)"
		}
		fmt.Printf("  %s %s %s%s%s\n",
			ui.Dim(fmt.Sprintf("[%d]", n)), ui.Cyan(branch), ui.Dim(ui.ShortPath(e.Path)), missing, cmuxMarker)
	}
	fmt.Println()
	return nil
}
