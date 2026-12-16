package webui

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/mturley/watcher"
	wgithub "github.com/mturley/watcher/github"
	"github.com/mturley/watcher/slack"
	"github.com/mturley/worktree/internal/cmux"
	"github.com/mturley/worktree/internal/gitfetch"
	"github.com/mturley/worktree/internal/jobs"
	"github.com/mturley/worktree/internal/linked"
	"github.com/mturley/worktree/internal/linkmeta"
	"github.com/mturley/worktree/internal/listeners"
	"github.com/mturley/worktree/internal/slackpoller"
	"github.com/mturley/worktree/internal/tasks"
)

type Server struct {
	DB      *sql.DB
	WebFS   fs.FS // rooted at the dist dir (index.html at top level)
	Port    int
	DevMode bool
	Logger  *log.Logger

	// fetcher runs the Code tab's background `git fetch`. It is created on
	// first use (see fetchScheduler) because its interval comes from the
	// config; tests set it directly to one with a fake Fetch. Serve cancels
	// fetcherCancel when it returns so in-flight fetches do not outlive it.
	fetcher       *gitfetch.Scheduler
	fetcherMu     sync.Mutex
	fetcherCancel context.CancelFunc

	// revs remembers the revs /api/worktree-diff/patch handed out; /file only
	// serves those. Created on first use (see revSet).
	revs   *revSet
	revsMu sync.Mutex

	// gitCache caches /api/worktree-git per worktree path. Created on
	// first use (see worktreeGitCache).
	gitCache   *worktreeGitCache
	gitCacheMu sync.Mutex

	// review resolves review comment positions and caches their inputs.
	// Created on first use (see reviewResolver).
	review   *reviewResolver
	reviewMu sync.Mutex

	// Security is required to serve (Start and Serve refuse a nil one). A
	// Handler built without it skips the Host and session guards, which is
	// what in-process tests rely on.
	Security *Security

	// Slack integration. These are nil/empty when Slack is unconfigured
	// (no credentials in watcher-auth.yaml); the Slack handlers
	// guard on SlackClient == nil and return 503 rather than nil-panicking.
	SlackClient slack.Client
	SlackPoller *slackpoller.Poller
	SlackDomain string
	// SlackCookie is the d= session cookie forwarded by the files.slack.com
	// image proxy for authenticated file downloads.
	SlackCookie string

	// pollInFlight guards against concurrent polls (ticker + poll-on-view
	// racing against the same DB/resource set).
	pollInFlight atomic.Bool

	// unconfigured tracks sources last seen without credentials, so the
	// "not configured" watcher-log warning is written once per transition.
	unconfiguredMu sync.Mutex
	unconfigured   map[string]bool

	// Slack enrichment caches (workspace emoji, channel names, current user).
	// emojiMu guards the cached map and the negative-cache fields ONLY; it is
	// never held across the emoji.list network call. emojiFetchMu is held
	// across that call instead, so concurrent misses make one Slack request
	// while cache HITS never block behind a request in flight.
	emojiMu        sync.Mutex
	emojiFetchMu   sync.Mutex
	emojiCache     map[string]string
	emojiErr       error
	emojiFailUntil time.Time

	groupsMu    sync.Mutex
	groupsCache map[string]slack.UserGroup

	channelMu    sync.Mutex
	channelCache map[string]string

	// acCache fronts every Slack-backed autocomplete lookup; see
	// autocomplete_cache.go for why it is mandatory. Server is constructed as
	// a bare struct literal by callers (cmd/ui.go and every test), so this is
	// lazily initialised via autocompleteCacheOrInit rather than a
	// constructor.
	acCacheOnce sync.Once
	acCache     *autocompleteCache

	currentUserMu    sync.Mutex
	currentUserID    string
	currentUserKnown bool

	// imageProxyTransport is the RoundTripper the image proxy uses for its
	// outbound fetch. If nil, handleImageProxy falls back to
	// http.DefaultTransport. handleImageProxy always layers its own
	// redirect-blocking CheckRedirect policy on top, regardless of this
	// value, so swapping the transport (e.g. in tests, to trust an
	// httptest server's self-signed TLS cert) can never disable that
	// protection.
	imageProxyTransport http.RoundTripper

	// pollSlackResource is a test seam for refreshSlackThread. When nil it
	// polls through pollOne, which needs real Slack credentials.
	pollSlackResource func(watcher.Resource)

	// cmuxList and cmuxListGroups are seams for tests. When nil, the handlers
	// call the real cmux package functions. Package cmux's own exec stub is
	// unexported, so injecting here is the only way to test the available path.
	cmuxList func() ([]cmux.Workspace, error)
	// openURL opens a URL in the machine's default browser (smartwatch
	// open-desktop); nil means browseropen.Default.
	openURL        func(string) error
	cmuxListGroups func() ([]cmux.WorkspaceGroup, error)
	// cmuxSetDescription is the same kind of seam for the notes sync.
	cmuxSetDescription func(workspaceRef, description string) error
	// cmuxTabs is the seam for the cmux tab's routes (cmux_tabs.go); nil
	// means the real cmux package.
	cmuxTabs *cmuxTabOps
	// cmuxTitleMu serializes workspace title writes that read the title
	// first — the unread sync (cmux_unread.go) and handleCmuxRename — so
	// neither writes back a title the other just replaced.
	cmuxTitleMu sync.Mutex

	// focus fans cmux focus changes out to the event streams; see
	// cmux_focus.go. cmuxWatchFocus is its seam; nil means cmux.WatchFocus.
	focusOnce      sync.Once
	focus          *cmuxFocusHub
	cmuxWatchFocus func(ctx context.Context, onFocus func(workspaceID string)) error

	// listeners fans listening-port snapshots out to the event streams and
	// runs the scanner while any stream wants them; see listeners.go.
	// listenersScan, listenersInterval and listenersScanTimeout are seams (nil → ScanListeners,
	// 0 → 10s). portScanDisabled is the Settings toggle
	// (ui.port_scan_disabled).
	listenersOnce     sync.Once
	listeners         *listenersHub
	listenersScan     func(ctx context.Context) (listeners.Snapshot, error)
	listenersInterval time.Duration
	// listenersScanTimeout bounds one scan (0 → 30s).
	listenersScanTimeout time.Duration
	portScanDisabled     atomic.Bool

	// jobsMgr runs the background jobs (worktree create and delete) and fans
	// each change out to the event streams; see jobs_api.go. Lazily built by
	// jobs(), since Server is a bare struct literal everywhere.
	jobsOnce sync.Once
	jobsMgr  *jobs.Manager

	// swUndo keeps what undoing a watch's mark needs, briefly; see
	// smartwatch_undo.go. Lazily built by swUndos().
	swUndoOnce sync.Once
	swUndo     *swUndoStore
	// swPreview pins mark all read previews, briefly; see
	// smartwatch_markall.go. Lazily built by swPreviews().
	swPreviewOnce sync.Once
	swPreview     *swPreviewStore

	// tabs is the browser notification registry; see tabs.go. Lazily built
	// by tabRegistry(), since Server is a bare struct literal everywhere.
	tabsOnce sync.Once
	tabs     *tabRegistry

	// Notification delivery; see notifier.go. transport pins a delivery path
	// for tests; nil picks cmux or browser on every delivery.
	transport notifyTransport
	// Seams: cmux availability and `cmux notify`, for tests.
	cmuxAvailable func() bool
	cmuxNotify    func(cmux.NotifyOptions) error
	// notifyOff is the Settings "Enable notifications" switch, inverted, and
	// notifyCommand the custom command ("" for none); see notify_command.go.
	notifyOff     atomic.Bool
	notifyCommand atomic.Pointer[string]

	// cmuxDisabled is the Settings toggle (ui.cmux_features_disabled); see
	// settings.go. ConfigPath and WatcherAuthPath are the files the Settings
	// modal edits; "" means each one's default.
	cmuxDisabled atomic.Bool
	// cmuxUITabOff is the Settings toggle (ui.cmux_ui_tab_disabled): with it
	// set, a new cmux workspace gets a plain terminal where the pinned
	// worktree UI browser tab would go.
	cmuxUITabOff    atomic.Bool
	ConfigPath      string
	WatcherAuthPath string
	// startEditor is the exec seam for "Open in editor" (editor_api.go); nil
	// means runEditor.
	startEditor func(name string, args ...string) error
	// purgeSweep is the seam for the deleted-task purge StartPolling
	// starts; nil means purgeDeletedTasks.
	purgeSweep func()

	// The per-service watcher gates (watchers.*); see watchers.go.
	githubOff, jiraOff, slackOff atomic.Bool
	// pollingStarted is set by StartPolling; a re-enabled watcher only
	// triggers an immediate poll when the loop is running.
	pollingStarted atomic.Bool
	// settingsMu serializes every settings write, so two saves can't
	// interleave a load and a save of the same file.
	settingsMu sync.Mutex
	// credCheck is a test seam for credential validation; nil uses the
	// watcher library's validators. See settings_creds.go.
	credCheck *credValidators

	// Blocker resolution; see blocker_status.go. taskHooksOnce guards
	// initTaskHooks. resolveMu serialises whole resolution passes (lookup,
	// ResolveBlockers, reconcile) within this process. blockerLookupFor,
	// when set, replaces blockerStatusLookup: a test seam.
	taskHooksOnce    sync.Once
	resolveMu        sync.Mutex
	blockerLookupFor func() tasks.StatusLookup

	// "Unblocked" notifications; see notify_unblock.go. unblockHold is the
	// hold before one is sent (0 = unblockHoldDefault) and notifyNow the
	// notifier's clock (nil = time.Now): test seams. unblockPending holds
	// the found ones until their hold elapses; unblockMu guards it.
	unblockHold    time.Duration
	notifyNow      func() time.Time
	unblockMu      sync.Mutex
	unblockPending []pendingUnblock

	// LinkResolver is a seam for tests; nil means a default resolver.
	LinkResolver *linkmeta.Resolver

	// LinkedSources is a seam for tests; nil means real sources built from
	// watcher-auth.yaml on each request (see linked_api.go).
	LinkedSources func() linked.Sources

	// linkedCache fronts /api/linked-resources; lazily built.
	linkedOnce  sync.Once
	linkedCache *ttlCache

	// FetchPRSummaries, FetchReviewThreads and FetchPRWriteContext are
	// seams for tests; nil means ghLib (gh_lib.go), the watcher library's
	// calls in production.
	// prThreadsCache fronts them for /api/pr-comments* (pr_comments_api.go);
	// lazily built.
	FetchPRSummaries    func(token string, refs []wgithub.PRRef) (map[wgithub.PRRef]wgithub.PRSummary, error)
	FetchReviewThreads  func(token string, ref wgithub.PRRef) (*wgithub.PRReviewThreads, error)
	FetchPRWriteContext func(token string, ref wgithub.PRRef) (*wgithub.PRWriteContext, error)
	// FetchRefs is a seam for tests; nil means ghLib.FetchRefs
	// (gitfetch.FetchRefs in production), the targeted fetch loadPRTarget
	// runs for a PR's missing commits.
	FetchRefs func(ctx context.Context, dir, remote string, refspecs ...string) error
	// StartReview, AddReviewThread, AddReviewReply, PostComment,
	// PostReply and SubmitReview are seams for tests; nil means ghLib, the
	// watcher library's writes in production (pr_write_api.go).
	StartReview     func(token, pullRequestID, commitOid string) (string, error)
	AddReviewThread func(token, reviewID string, c wgithub.NewReviewComment) (int64, error)
	AddReviewReply  func(token, reviewID, threadID, body string) (int64, error)
	PostComment     func(token string, ref wgithub.PRRef, commitOid string, c wgithub.NewReviewComment) (int64, error)
	PostReply       func(token string, ref wgithub.PRRef, inReplyTo int64, body string) (int64, error)
	SubmitReview    func(token, reviewID, event, body string) error
	prThreadsOnce   sync.Once
	prThreadsCache  *ttlCache
	// prSubmitLocks holds one *sync.Mutex per worktree path, serialising
	// /api/pr-write/submit and the review dialog's reconcile
	// (pr_write_api.go).
	prSubmitLocks sync.Map
	// notesMu holds one *sync.Mutex per worktree path, serialising the
	// two-way notes sync (notes_sync.go) for that worktree.
	notesMu sync.Map
	// allowSingleWhilePending lifts the pending-review gate on single
	// writes (singleBlockedByPending); tests only.
	allowSingleWhilePending bool
	// prAuthErrLogged is the last watcher-auth.yaml read error logged by githubToken.
	prAuthErrMu     sync.Mutex
	prAuthErrLogged string

	// BuildCommit is the full git SHA the binary was built from, compared
	// against the repo's main branch by the update check (update_check.go).
	// Empty disables the check.
	BuildCommit string
	// updateAPIBase is a seam for tests; "" means https://api.github.com.
	updateAPIBase string
	updateOnce    sync.Once
	update        *updateChecker
}

func (s *Server) Handler() http.Handler {
	s.initTaskHooks()
	mux := http.NewServeMux()
	for _, rt := range s.routes() {
		mux.HandleFunc(rt.pattern, rt.handler)
	}
	if !s.DevMode && s.WebFS != nil {
		mux.HandleFunc("/", s.serveStatic)
	}
	return s.wrap(mux)
}

// wrap applies the request guards. Outermost first: the Host allowlist, so
// nothing routes a rebound request; then the request-forgery guard; then the
// session check.
func (s *Server) wrap(h http.Handler) http.Handler {
	if s.Security != nil {
		h = s.requireSession(h)
	}
	h = guardMutations(h)
	if s.Security != nil {
		h = hostGuard(s.Security.AllowedHosts, s.Logger, h)
	}
	return h
}

type route struct {
	pattern string
	handler http.HandlerFunc
}

// routes is the API route table. Every entry declares its method, and tests
// iterate it, so a route added here is covered by the auth tests
// automatically.
func (s *Server) routes() []route {
	return []route{
		{"GET /api/worktrees", s.handleWorktrees},
		{"GET /api/settings", s.handleSettings},
		{"GET /api/update-status", s.handleUpdateStatus},
		{"PUT /api/settings/worktree", s.handleSettingsWorktree},
		{"PUT /api/settings/watcher-auth", s.handleSettingsWatcherAuth},
		{"PUT /api/settings/watcher-config", s.handleSettingsWatcherConfig},
		{"PUT /api/settings/password", s.handlePasswordReplace},
		{"PUT /api/settings/credentials/{service}", s.handleCredReplace},
		{"POST /api/settings/credentials/{service}/test", s.handleCredTest},
		{"GET /api/linked-resources", s.handleLinkedResources},
		{"GET /api/linked-resources/children", s.handleLinkedChildren},
		{"GET /api/timeline", s.handleGlobalTimeline},
		{"GET /api/event-text-change", s.handleEventTextChange},
		{"GET /api/worktree-timeline", s.handleWorktreeTimeline},
		{"POST /api/worktrees/poll", s.handlePollWorktree},
		{"GET /api/watchers", s.handleWatchers},
		{"POST /api/watchers/poll", s.handleWatchersPoll},
		{"GET /api/watchers/resources", s.handleWatchedResources},
		{"GET /api/watchers/health", s.handleWatcherHealth},
		{"GET /api/watchers/log", s.handleWatcherLog},
		{"GET /api/worktree-resources", s.handleWorktreeResources},
		{"GET /api/all-resources", s.handleAllResources},
		{"POST /api/resource-meta", s.handleSetResourceMeta},
		{"POST /api/resource-read", s.handleResourceRead},
		{"POST /api/resource-read/restore", s.handleResourceReadRestore},
		{"GET /api/event", s.handleEvent},
		{"POST /api/event-read", s.handleEventRead},
		{"POST /api/event-unread", s.handleEventUnread},
		{"POST /api/event-read/restore", s.handleEventReadRestore},
		{"POST /api/worktree-resources/add", s.handleAddResource},
		{"POST /api/worktrees/delete", s.handleDeleteWorktree},
		{"POST /api/worktrees/open-editor", s.handleOpenEditor},
		{"POST /api/worktree-resources/remove", s.handleRemoveResource},
		{"POST /api/worktree-resources/restore", s.handleRestoreResource},
		{"POST /api/worktree-resources/primary", s.handleSetResourcePrimary},
		{"POST /api/worktree-resources/order", s.handleSetResourceOrder},
		{"GET /api/stream", s.handleStream},
		{"GET /api/jobs", s.handleJobs},
		{"POST /api/jobs/answer", s.handleJobAnswer},
		{"POST /api/jobs/retry", s.handleJobRetry},
		{"POST /api/jobs/dismiss", s.handleJobDismiss},
		{"POST /api/tabs/presence", s.handleTabPresence},
		{"POST /api/tabs/ack", s.handleTabAck},

		// Slack thread/reply/react + image proxies (folded in from slack-mini).
		{"GET /api/thread", s.handleThread},
		{"POST /api/thread/mark-read", s.handleMarkRead},
		{"POST /api/thread/mark-unread", s.handleMarkUnread},
		{"POST /api/thread/restore-read", s.handleRestoreRead},
		{"POST /api/thread/reply", s.handleReply},
		{"POST /api/thread/react", s.handleReact},
		{"GET /api/slack-config", s.handleSlackConfig},
		{"GET /api/slack-autocomplete", s.handleSlackAutocomplete},
		{"GET /api/thread-events", s.handleThreadEvents},
		{"GET /api/worktree-info", s.handleWorktreeInfo},
		{"GET /api/worktree-git", s.handleWorktreeGit},
		{"GET /api/worktree-diff/commits", s.handleDiffCommits},
		{"GET /api/worktree-diff/files", s.handleDiffFiles},
		{"GET /api/worktree-diff/patch", s.handleDiffPatch},
		{"GET /api/worktree-diff/file", s.handleDiffFile},
		{"GET /api/worktree-notes", s.handleGetWorktreeNotes},
		{"POST /api/worktree-notes", s.handleSetWorktreeNotes},
		{"GET /api/review-comments", s.handleListReviewComments},
		{"POST /api/review-comments", s.handleCreateReviewComment},
		{"POST /api/review-comments/update", s.handleUpdateReviewComment},
		{"POST /api/review-comments/delete", s.handleDeleteReviewComment},
		{"POST /api/review-comments/clear", s.handleClearReviewComments},
		{"GET /api/pr-comments", s.handlePRComments},
		{"GET /api/pr-comments/threads", s.handlePRCommentThreads},
		{"GET /api/pr-comments/locate", s.handlePRCommentLocate},
		{"GET /api/pr-write/check", s.handlePRWriteCheck},
		{"POST /api/pr-write/comment", s.handlePRWriteComment},
		{"POST /api/pr-write/reply", s.handlePRWriteReply},
		{"GET /api/pr-write/review", s.handlePRWriteReview},
		{"POST /api/pr-write/submit", s.handlePRWriteSubmit},
		{"POST /api/notify", s.handleSetNotify},
		{"GET /api/tasks", s.handleListTasks},
		{"POST /api/tasks", s.handleCreateTask},
		{"POST /api/tasks/update", s.handleUpdateTask},
		{"POST /api/tasks/state", s.handleSetTaskState},
		{"POST /api/tasks/undo", s.handleUndo},
		{"POST /api/tasks/move", s.handleMoveTask},
		{"GET /api/tasks/detail", s.handleTaskDetail},
		{"GET /api/tasks/activity", s.handleTaskActivity},
		{"POST /api/tasks/delete", s.handleDeleteTask},
		{"POST /api/tasks/links/add", s.handleAddTaskLink},
		{"POST /api/tasks/links/remove", s.handleRemoveTaskLink},
		{"POST /api/tasks/links/focus", s.handleSetTaskLinkFocus},
		{"POST /api/tasks/links/order", s.handleSetTaskLinkOrder},
		{"POST /api/tasks/subtasks/add", s.handleAddSubtask},
		{"POST /api/tasks/subtasks/edit", s.handleEditSubtask},
		{"POST /api/tasks/subtasks/check", s.handleCheckSubtask},
		{"POST /api/tasks/subtasks/remove", s.handleRemoveSubtask},
		{"POST /api/tasks/subtasks/order", s.handleSetSubtaskOrder},
		{"POST /api/tasks/worklog/add", s.handleAddWorkLog},
		{"POST /api/tasks/worklog/edit", s.handleEditWorkLog},
		{"POST /api/tasks/worklog/delete", s.handleDeleteWorkLog},
		{"POST /api/tasks/blockers/add", s.handleAddTaskBlocker},
		{"POST /api/tasks/blockers/remove", s.handleRemoveTaskBlocker},
		{"POST /api/tasks/blockers/resolve", s.handleResolveTaskBlocker},
		{"POST /api/tasks/events/link", s.handleLinkTaskEvent},
		{"POST /api/tasks/events/unlink", s.handleUnlinkTaskEvent},
		{"POST /api/tasks/from-event", s.handleTaskFromEvent},
		{"POST /api/task-read", s.handleTaskRead},
		{"POST /api/task-read/restore", s.handleTaskReadRestore},
		{"GET /api/task-unread", s.handleTaskUnread},
		{"GET /api/cmux", s.handleCmux},
		{"GET /api/cmux-groups", s.handleCmuxGroups},
		{"GET /api/cmux/focused", s.handleCmuxFocused},
		{"POST /api/cmux/select", s.handleCmuxSelect},
		{"POST /api/cmux/create", s.handleCmuxCreate},
		{"GET /api/cmux/tree", s.handleCmuxTree},
		{"GET /api/cmux/browser-tabs", s.handleCmuxBrowserTabs},
		{"GET /api/cmux/peek", s.handleCmuxPeek},
		{"POST /api/cmux/rename", s.handleCmuxRename},
		{"POST /api/cmux/color", s.handleCmuxColor},
		{"POST /api/cmux/focus-tab", s.handleCmuxFocusTab},
		{"POST /api/cmux/close-tab", s.handleCmuxCloseTab},
		{"POST /api/cmux/move-tab", s.handleCmuxMoveTab},
		{"GET /api/jira-icon", s.handleJiraIcon},
		{"GET /api/slack-avatar", s.handleSlackAvatar},
		{"POST /api/worktrees/create", s.handleCreateWorktree},
		{"GET /api/worktrees/default-branch", s.handleDefaultBranch},
		{"GET /api/repos", s.handleRepos},
		{"GET /api/repo-dotfiles", s.handleRepoDotfiles},
		{"GET /api/slack-emoji", s.handleSlackEmoji},
		{"GET /api/slack-file", s.handleSlackFile},
		// Open-host proxy for third-party unfurl images (preview/favicon/footer).
		{"GET /api/slack-image", s.handleImage},

		{"POST /api/resource-resolve", s.handleResourceResolve},
		{"GET /api/resource-type", s.handleResourceType},
		// The same open-host image proxy handler as /api/slack-image, under a
		// name that is honest about who is calling it. A link's favicon and
		// preview image are third-party URLs from arbitrary sites, which is
		// exactly what handleImage was built for.
		{"GET /api/link-image", s.handleImage},

		// Authentication. POST /api/login is the one /api/ route
		// requireSession lets through without a session.
		{"POST /api/login", s.handleLogin},
		{"POST /api/logout", s.handleLogout},
		{"GET /api/session", s.handleSession},
		{"GET /api/sessions", s.handleSessions},
		{"POST /api/sessions/revoke", s.handleRevokeSession},

		// Smartwatch API: bearer token only, never the cookie
		// (smartwatch_api.go). Login is reachable without a session.
		{"POST /api/smartwatch/login", s.handleSmartwatchLogin},
		{"GET /api/smartwatch/ping", s.handleSmartwatchPing},
		{"GET /api/smartwatch/home", s.handleSmartwatchHome},
		{"GET /api/smartwatch/activity", s.handleSmartwatchActivity},
		{"POST /api/smartwatch/undo", s.handleSmartwatchUndo},
		{"GET /api/smartwatch/undo/preview", s.handleSmartwatchUndoPreview},
		{"POST /api/smartwatch/mark-all/preview", s.handleSmartwatchMarkAllPreview},
		{"POST /api/smartwatch/mark-all", s.handleSmartwatchMarkAll},
		{"GET /api/smartwatch/event", s.handleSmartwatchEvent},
		{"POST /api/smartwatch/event-read", s.handleSmartwatchEventRead},
		{"POST /api/smartwatch/event-unread", s.handleSmartwatchEventUnread},
		{"GET /api/smartwatch/tasks", s.handleSmartwatchTasks},
		{"GET /api/smartwatch/task", s.handleSmartwatchTask},
		{"GET /api/smartwatch/resources", s.handleSmartwatchResources},
		{"POST /api/smartwatch/open-desktop", s.handleSmartwatchOpenDesktop},
		{"POST /api/smartwatch/cmux-switch", s.handleSmartwatchCmuxSwitch},
	}
}

// serveStatic serves the built UI. A cmux browser tab that wakes from sleep
// is rebuilt from WebKit's cached index.html, so index.html is never cached:
// a cached copy names the hashed bundle of whatever build was installed then,
// which `make install` has since removed. And a missing asset is a 404, not
// the SPA fallback: index.html served as a module script is refused without
// any error the page can see, leaving it blank.
func (s *Server) serveStatic(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		info, err := fs.Stat(s.WebFS, strings.TrimSuffix(r.URL.Path[1:], "/"))
		if err == nil && !info.IsDir() {
			http.FileServer(http.FS(s.WebFS)).ServeHTTP(w, r)
			return
		}
		if errors.Is(err, fs.ErrNotExist) && strings.HasPrefix(r.URL.Path, "/assets/") {
			http.NotFound(w, r)
			return
		}
	}
	indexData, err := fs.ReadFile(s.WebFS, "index.html")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(indexData)
}

// listenAddr is the plain-HTTP listener's address. It is always loopback:
// other devices use the HTTPS listener.
func (s *Server) listenAddr() string {
	return net.JoinHostPort("127.0.0.1", strconv.Itoa(s.Port))
}

// Start opens the loopback HTTP listener and, when remote access is
// configured, the HTTPS listener on every interface, then serves both.
func (s *Server) Start() error {
	if err := s.Security.validate(); err != nil {
		return err
	}
	httpLn, err := net.Listen("tcp", s.listenAddr())
	if err != nil {
		return err
	}
	var httpsLn net.Listener
	if s.Security.Remote() {
		// Every interface, loopback included: the .local name resolves to
		// 127.0.0.1 on this machine, so the phone's URL works here too.
		httpsLn, err = net.Listen("tcp", net.JoinHostPort("", strconv.Itoa(s.Security.HTTPSPort)))
		if err != nil {
			httpLn.Close()
			return err
		}
	}
	return s.Serve(httpLn, httpsLn)
}

// Serve serves on listeners that are already open; httpsLn may be nil. It
// returns when either server stops, and closes both.
func (s *Server) Serve(httpLn, httpsLn net.Listener) error {
	if err := s.Security.validate(); err != nil {
		return err
	}
	defer s.stopFetcher()
	h := s.Handler()
	errc := make(chan error, 2)

	local := &http.Server{Handler: h, ReadHeaderTimeout: 10 * time.Second}
	if s.Logger != nil {
		s.Logger.Printf("worktree UI listening on http://%s", httpLn.Addr())
	}
	go func() { errc <- local.Serve(httpLn) }()

	var remote *http.Server
	if httpsLn != nil {
		remote = &http.Server{Handler: h, ReadHeaderTimeout: 10 * time.Second}
		if s.Logger != nil {
			s.Logger.Printf("worktree UI listening for other devices on https://%s", httpsLn.Addr())
		}
		go func() { errc <- remote.ServeTLS(httpsLn, s.Security.CertFile, s.Security.KeyFile) }()
	}

	err := <-errc
	local.Close()
	if remote != nil {
		remote.Close()
	}
	// ServeTLS returns before tracking httpsLn when the certificate fails to
	// load, so remote.Close() above has nothing to close in that case. Close
	// the listener directly too; closing an already-closed one is harmless.
	if httpsLn != nil {
		httpsLn.Close()
	}
	return err
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
