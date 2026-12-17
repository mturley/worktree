package tasks

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// State is a task's progress.
type State string

const (
	StateNotStarted State = "not_started"
	StateInProgress State = "in_progress"
	StateDone       State = "done"
)

func (s State) valid() bool {
	return s == StateNotStarted || s == StateInProgress || s == StateDone
}

// Priority is a task's priority; PriorityNone when unset.
type Priority string

const (
	PriorityHigh   Priority = "high"
	PriorityMedium Priority = "medium"
	PriorityLow    Priority = "low"
	PriorityNone   Priority = "none"
)

func (p Priority) valid() bool {
	return p == PriorityHigh || p == PriorityMedium || p == PriorityLow || p == PriorityNone
}

// Actor kinds stamped on every event.
const (
	ActorUser  = "user"
	ActorAgent = "agent"
	// ActorSystem is worktree itself, e.g. the blocker resolver. Only
	// internal write paths accept it (validInternalActor): every public
	// write function rejects it, so the CLI and the web, which build an
	// Actor from their input, can never write as system.
	ActorSystem = "system"
)

// Actor is who made a change: the user, or an agent (optionally naming its
// session), or (internal callers only) the system.
type Actor struct {
	Kind    string // ActorUser, ActorAgent, or ActorSystem (internal only)
	Session string
}

var (
	// ErrNotFound is returned for a task that does not exist or was deleted.
	ErrNotFound = errors.New("task not found")
	// ErrInvalid is wrapped with a message saying what was wrong with the input.
	ErrInvalid = errors.New("invalid task input")
	// ErrLinkNotFound is returned for a link the task does not have. It
	// wraps ErrNotFound; test for it to tell a missing link from a missing
	// task.
	ErrLinkNotFound = fmt.Errorf("%w: no such link", ErrNotFound)
)

// Task is one to-do item.
type Task struct {
	ID          int64
	Title       string
	Description string
	State       State
	Priority    Priority
	Starred     bool
	Due         string // "YYYY-MM-DD" or ""
	Rank        string
	// RFC3339 UTC; "" when unset.
	CreatedAt, UpdatedAt, StartedAt, CompletedAt string
	Links                                        []Link    // filled by Get/List, in display order
	Implicit                                     []string  // canonical worktree paths actively following a resource link, sorted
	Archived                                     bool      // has links and every one is archived; false for a global task
	Subtasks                                     []Subtask // filled by Get/List, never nil
	// Blocked is true while any blocker is unresolved; BlockerCount is the
	// number of unresolved blockers. Filled by Get/List. A done task is
	// never blocked: both are false and 0 for it.
	Blocked      bool
	BlockerCount int
}

// NewTask is the input to Create. A zero Priority means PriorityNone, and a
// zero State means StateNotStarted.
type NewTask struct {
	Title, Description string
	Priority           Priority
	Starred            bool
	// State the task starts in: StateNotStarted (the default) or
	// StateInProgress, which also records a task_state_changed event, as
	// though SetState had been called right after the create. StateDone is
	// ErrInvalid: a task is not completed before it exists.
	State State
	Due   string
	Focus []LinkTarget // the creating context, linked as Focus
	// Placement, in the same transaction as the insert. Neither set means
	// the bottom of the master order; both set is ErrInvalid.
	After  int64 // place immediately after this task (as MoveAfter); 0 = unset
	Before int64 // place immediately before this task (as MoveBefore); 0 = unset
}

// Patch is the input to Update. A nil field is left alone; Due "" clears.
type Patch struct {
	Title, Description *string
	Priority           *Priority
	Starred            *bool
	Due                *string
}

// StateChange reports what SetState did, with the timestamps before and
// after so a caller can offer an undo. EventID is 0 when nothing changed.
type StateChange struct {
	From, To                                               State
	PrevStartedAt, PrevCompletedAt, StartedAt, CompletedAt string
	EventID                                                int64
}

func now() string { return time.Now().UTC().Format(time.RFC3339) }

func bit(b bool) int {
	if b {
		return 1
	}
	return 0
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// validActor is the check every public write function makes: user or agent
// only, never system.
func validActor(a Actor) error {
	if a.Kind != ActorUser && a.Kind != ActorAgent {
		return fmt.Errorf("%w: actor kind %q is not %q or %q", ErrInvalid, a.Kind, ActorUser, ActorAgent)
	}
	return nil
}

// validInternalActor also accepts ActorSystem. It is for internal write
// paths (the blocker resolver) and is record's last line of defence, so no
// event is ever stamped with an unknown actor.
func validInternalActor(a Actor) error {
	if a.Kind == ActorSystem {
		return nil
	}
	return validActor(a)
}

func cleanTitle(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", fmt.Errorf("%w: title is empty", ErrInvalid)
	}
	return s, nil
}

func validDue(s string) error {
	if s == "" {
		return nil
	}
	if _, err := time.Parse("2006-01-02", s); err != nil {
		return fmt.Errorf("%w: due date %q is not YYYY-MM-DD", ErrInvalid, s)
	}
	return nil
}

func validState(s State) error {
	if !s.valid() {
		return fmt.Errorf("%w: state %q is not not_started, in_progress or done", ErrInvalid, s)
	}
	return nil
}

func validPriority(p Priority) error {
	if !p.valid() {
		return fmt.Errorf("%w: priority %q is not high, medium, low or none", ErrInvalid, p)
	}
	return nil
}

// dbtx is what the package's reads and writes run against: satisfied by
// *sql.Conn (inside inTx's transaction) and by *sql.DB (plain reads).
type dbtx interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// bg is the context every query runs under; nothing here is cancellable.
var bg = context.Background()

const taskCols = `id, title, description, state, priority, starred, due_date, rank,
	created_at, updated_at, started_at, completed_at`

// load reads a live (not deleted) task's own columns.
func load(q dbtx, id int64) (Task, error) {
	var t Task
	var starred int
	var due, started, completed sql.NullString
	err := q.QueryRowContext(bg, `SELECT `+taskCols+` FROM tasks WHERE id = ? AND deleted_at IS NULL`, id).Scan(
		&t.ID, &t.Title, &t.Description, &t.State, &t.Priority, &starred, &due, &t.Rank,
		&t.CreatedAt, &t.UpdatedAt, &started, &completed)
	if errors.Is(err, sql.ErrNoRows) {
		return Task{}, ErrNotFound
	}
	if err != nil {
		return Task{}, err
	}
	t.Starred = starred != 0
	t.Due, t.StartedAt, t.CompletedAt = due.String, started.String, completed.String
	return t, nil
}

// touch bumps taskID's updated_at to ts. Writes to a task's links and
// subtasks call it, so updated_at reflects any change to the task.
func touch(tx dbtx, taskID int64, ts string) error {
	_, err := tx.ExecContext(bg, `UPDATE tasks SET updated_at = ? WHERE id = ?`, ts, taskID)
	return err
}

// inTx runs fn in a transaction, committing only when it returns nil.
// When fn wrote anything, the commit also bumps tasks_version, so every
// committed change (moves and subtask reorders included) is visible to
// Version. A fn that returns nil without writing (a no-op) bumps nothing.
//
// It takes the write lock up front with BEGIN IMMEDIATE on a dedicated
// connection. Every write here reads before it writes, and under the
// rollback journal a deferred transaction's read-to-write lock upgrade fails
// at once with SQLITE_BUSY when another connection (the `worktree ui` poll
// loop, another CLI) holds a lock: busy_timeout is not consulted there.
// Waiting for the lock at BEGIN is where busy_timeout does apply.
func inTx(conn *sql.DB, fn func(dbtx) error) error {
	c, err := conn.Conn(bg)
	if err != nil {
		return err
	}
	defer c.Close()
	if _, err := c.ExecContext(bg, `BEGIN IMMEDIATE`); err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			// Covers fn's error, a failed COMMIT and a panic alike, so the
			// connection never goes back to the pool mid-transaction.
			_, _ = c.ExecContext(bg, `ROLLBACK`)
		}
	}()
	// total_changes() is per connection and cumulative, and c is ours alone
	// for the transaction, so the difference across fn is exactly what fn
	// wrote.
	before, err := totalChanges(c)
	if err != nil {
		return err
	}
	if err := fn(c); err != nil {
		return err
	}
	after, err := totalChanges(c)
	if err != nil {
		return err
	}
	if after != before {
		if _, err := c.ExecContext(bg, `UPDATE tasks_version SET v = v + 1 WHERE id = 1`); err != nil {
			return err
		}
	}
	if _, err := c.ExecContext(bg, `COMMIT`); err != nil {
		return err
	}
	done = true
	return nil
}

func totalChanges(q dbtx) (int64, error) {
	var n int64
	err := q.QueryRowContext(bg, `SELECT total_changes()`).Scan(&n)
	return n, err
}

// Version returns the tasks change counter. It increases monotonically:
// every committed write in this package bumps it, and nothing else does.
func Version(conn *sql.DB) (int64, error) {
	var v int64
	err := conn.QueryRowContext(bg, `SELECT v FROM tasks_version WHERE id = 1`).Scan(&v)
	return v, err
}

// Create adds a task at the bottom of the master order (or next to n.After
// or n.Before, as MoveAfter/MoveBefore would place it), linking each of
// n.Focus as a Focus link (duplicates collapse to one).
func Create(conn *sql.DB, a Actor, n NewTask) (Task, error) {
	p, err := prepareNew(a, n)
	if err != nil {
		return Task{}, err
	}
	var id int64
	err = inTx(conn, func(tx dbtx) error {
		id, err = createTx(tx, a, p)
		return err
	})
	if err != nil {
		return Task{}, err
	}
	return Get(conn, id)
}

// preparedTask is a NewTask validated and normalised for createTx.
type preparedTask struct {
	NewTask
	title string
	focus []LinkTarget
}

// prepareNew validates a and n outside any transaction.
func prepareNew(a Actor, n NewTask) (preparedTask, error) {
	if err := validActor(a); err != nil {
		return preparedTask{}, err
	}
	if n.After != 0 && n.Before != 0 {
		return preparedTask{}, fmt.Errorf("%w: set at most one of after and before", ErrInvalid)
	}
	title, err := cleanTitle(n.Title)
	if err != nil {
		return preparedTask{}, err
	}
	if n.Priority == "" {
		n.Priority = PriorityNone
	}
	if err := validPriority(n.Priority); err != nil {
		return preparedTask{}, err
	}
	if n.State == "" {
		n.State = StateNotStarted
	}
	if n.State != StateNotStarted && n.State != StateInProgress {
		return preparedTask{}, fmt.Errorf("%w: state %q is not %q or %q", ErrInvalid, n.State, StateNotStarted, StateInProgress)
	}
	if err := validDue(n.Due); err != nil {
		return preparedTask{}, err
	}
	var focus []LinkTarget
	seen := map[LinkTarget]bool{}
	for _, f := range n.Focus {
		lt, err := normalize(f)
		if err != nil {
			return preparedTask{}, err
		}
		if !seen[lt] {
			seen[lt] = true
			focus = append(focus, lt)
		}
	}
	return preparedTask{NewTask: n, title: title, focus: focus}, nil
}

// createTx inserts p inside an inTx body and returns its id. It calls no
// public function (they open their own transaction and would deadlock).
func createTx(tx dbtx, a Actor, p preparedTask) (int64, error) {
	var lo, hi string
	var err error
	switch {
	case p.After != 0:
		// The new row isn't inserted yet, so there is no id to exclude.
		if lo, hi, err = relativeBounds(tx, 0, p.After, true); err != nil {
			return 0, err
		}
	case p.Before != 0:
		if lo, hi, err = relativeBounds(tx, 0, p.Before, false); err != nil {
			return 0, err
		}
	default:
		// Max over ALL rows, deleted included, so a later restore can't
		// collide with a newer task's rank.
		var last sql.NullString
		if err := tx.QueryRowContext(bg, `SELECT MAX(rank) FROM tasks`).Scan(&last); err != nil {
			return 0, err
		}
		lo = last.String
	}
	rank, err := KeyBetween(lo, hi)
	if err != nil {
		return 0, err
	}
	ts := now()
	// started_at only exists for a task created already in progress; nothing
	// is ever created completed (prepareNew refuses StateDone).
	started := ""
	if p.State == StateInProgress {
		started = ts
	}
	res, err := tx.ExecContext(bg,
		`INSERT INTO tasks (title, description, state, priority, starred, due_date, rank, created_at, updated_at, started_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		p.title, p.Description, p.State, p.Priority, bit(p.Starred), nullable(p.Due), rank, ts, ts, nullable(started))
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	if _, err := record(tx, a, id, ts, EventTaskCreated, nil); err != nil {
		return 0, err
	}
	// Starting at creation is still a state change: it records the same
	// event SetState would, so the history reads created-then-started and
	// the undo rules need no case of their own. Both events share `ts`, so
	// the later id orders it after the create.
	if p.State != StateNotStarted {
		empty := ""
		if _, err := record(tx, a, id, ts, EventTaskStateChanged, stateChangePayload{
			From: StateNotStarted, To: p.State,
			PrevStartedAt: &empty, PrevCompletedAt: &empty,
		}); err != nil {
			return 0, err
		}
	}
	for _, lt := range p.focus {
		if err := insertLink(tx, id, lt, true, ts); err != nil {
			return 0, err
		}
	}
	return id, nil
}

// Get returns a task with its links, implicit worktrees and archived state,
// or ErrNotFound when it is missing or deleted. It is List over every task,
// completed and archived included, narrowed to id.
func Get(conn *sql.DB, id int64) (Task, error) {
	ts, err := list(conn, Filter{IncludeCompleted: true, IncludeArchived: true}, &id)
	if err != nil {
		return Task{}, err
	}
	if len(ts) == 0 {
		return Task{}, ErrNotFound
	}
	return ts[0], nil
}

// Update applies p, bumping updated_at. It records no event: edits are not
// task events. A patch that changes nothing writes nothing.
func Update(conn *sql.DB, a Actor, id int64, p Patch) (Task, error) {
	if err := validActor(a); err != nil {
		return Task{}, err
	}
	if p.Title != nil {
		t, err := cleanTitle(*p.Title)
		if err != nil {
			return Task{}, err
		}
		p.Title = &t
	}
	if p.Priority != nil {
		if err := validPriority(*p.Priority); err != nil {
			return Task{}, err
		}
	}
	if p.Due != nil {
		if err := validDue(*p.Due); err != nil {
			return Task{}, err
		}
	}
	err := inTx(conn, func(tx dbtx) error {
		cur, err := load(tx, id)
		if err != nil {
			return err
		}
		next := cur
		if p.Title != nil {
			next.Title = *p.Title
		}
		if p.Description != nil {
			next.Description = *p.Description
		}
		if p.Priority != nil {
			next.Priority = *p.Priority
		}
		if p.Starred != nil {
			next.Starred = *p.Starred
		}
		if p.Due != nil {
			next.Due = *p.Due
		}
		if next.Title == cur.Title && next.Description == cur.Description && next.Priority == cur.Priority &&
			next.Starred == cur.Starred && next.Due == cur.Due {
			return nil
		}
		_, err = tx.ExecContext(bg,
			`UPDATE tasks SET title = ?, description = ?, priority = ?, starred = ?, due_date = ?, updated_at = ?
			 WHERE id = ?`,
			next.Title, next.Description, next.Priority, bit(next.Starred), nullable(next.Due), now(), id)
		return err
	})
	if err != nil {
		return Task{}, err
	}
	return Get(conn, id)
}

// stateChangePayload is a task_state_changed event's payload: everything
// UndoStateChange needs to put the change back. The Prev* fields are
// pointers so an event recorded before they existed reads as nil, not as
// "unset".
type stateChangePayload struct {
	From            State          `json:"from"`
	To              State          `json:"to"`
	PrevStartedAt   *string        `json:"prev_started_at"`
	PrevCompletedAt *string        `json:"prev_completed_at"`
	Cascade         []cascadeEntry `json:"cascade,omitempty"`
}

// deletePayload is a task_deleted event's payload.
type deletePayload struct {
	Cascade []cascadeEntry `json:"cascade,omitempty"`
}

// SetState moves a task to state to, maintaining started_at (set on first
// reaching in_progress or done, cleared on returning to not_started) and
// completed_at (set on entering done, cleared on leaving it). Setting the
// current state changes nothing and returns EventID 0. In the same
// transaction it settles the task blockers involving the task (see
// settleTaskBlockersTx): completing it resolves the blockers naming it,
// leaving done unresolves them. Its event lists them as its cascade, and
// sc.EventID is what UndoStateChange takes.
func SetState(conn *sql.DB, a Actor, id int64, to State) (StateChange, error) {
	if err := validActor(a); err != nil {
		return StateChange{}, err
	}
	if err := validState(to); err != nil {
		return StateChange{}, err
	}
	var sc StateChange
	err := inTx(conn, func(tx dbtx) error {
		cur, err := load(tx, id)
		if err != nil {
			return err
		}
		sc = StateChange{
			From: cur.State, To: to,
			PrevStartedAt: cur.StartedAt, PrevCompletedAt: cur.CompletedAt,
			StartedAt: cur.StartedAt, CompletedAt: cur.CompletedAt,
		}
		if cur.State == to {
			return nil
		}
		ts := now()
		switch to {
		case StateNotStarted:
			sc.StartedAt, sc.CompletedAt = "", ""
		case StateInProgress:
			if sc.StartedAt == "" {
				sc.StartedAt = ts
			}
			sc.CompletedAt = ""
		case StateDone:
			if sc.StartedAt == "" {
				sc.StartedAt = ts
			}
			sc.CompletedAt = ts
		}
		if _, err := tx.ExecContext(bg,
			`UPDATE tasks SET state = ?, started_at = ?, completed_at = ?, updated_at = ? WHERE id = ?`,
			to, nullable(sc.StartedAt), nullable(sc.CompletedAt), ts, id); err != nil {
			return err
		}
		cascade, err := settleTaskBlockersTx(tx, id, ts, markNone)
		if err != nil {
			return err
		}
		sc.EventID, err = record(tx, a, id, ts, EventTaskStateChanged, stateChangePayload{
			From: cur.State, To: to,
			PrevStartedAt: &sc.PrevStartedAt, PrevCompletedAt: &sc.PrevCompletedAt,
			Cascade: cascade,
		})
		return err
	})
	if err != nil {
		return StateChange{}, err
	}
	if sc.From != sc.To {
		// Completing releases the task's holds; reopening re-acquires them.
		reconcileHoldsAfterWrite(conn)
	}
	return sc, nil
}

// Delete soft-deletes a task by setting deleted_at, returning the ID of the
// task_deleted event it records (for UndoDelete to point at). Its events
// remain. In the same transaction the task blockers naming it resolve as
// "deleted", listed as the event's cascade.
func Delete(conn *sql.DB, a Actor, id int64) (int64, error) {
	if err := validActor(a); err != nil {
		return 0, err
	}
	var eventID int64
	err := inTx(conn, func(tx dbtx) error {
		ts := now()
		res, err := tx.ExecContext(bg, `UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`, ts, ts, id)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		cascade, err := settleTaskBlockersTx(tx, id, ts, markNone)
		if err != nil {
			return err
		}
		eventID, err = record(tx, a, id, ts, EventTaskDeleted, deletePayload{Cascade: cascade})
		return err
	})
	if err != nil {
		return 0, err
	}
	reconcileHoldsAfterWrite(conn) // a deleted task holds nothing
	return eventID, nil
}
