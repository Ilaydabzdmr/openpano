package vcs

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/doc"
)

// Error is a failure with a stable code the protocol passes to the client.
type Error struct {
	Code string // bad_request | not_found | ref_moved | conflict | storage
	Msg  string
}

func (e *Error) Error() string { return e.Msg }

func bad(format string, a ...any) error { return &Error{"bad_request", fmt.Sprintf(format, a...)} }

// codeOf maps any error to a protocol Error.
func codeOf(err error) *Error {
	var e *Error
	switch {
	case err == nil:
		return nil
	case errors.As(err, &e):
		return e
	case errors.Is(err, ErrRefMoved):
		return &Error{"ref_moved", err.Error()}
	case errors.Is(err, ErrNotFound), errors.Is(err, board.ErrNoBranch):
		return &Error{"not_found", err.Error()}
	default:
		return &Error{"storage", err.Error()}
	}
}

// AsError returns err as a *Error (wrapping unknown errors as "storage").
func AsError(err error) *Error { return codeOf(err) }

// Service joins the repository of a board with its live boards (one per branch).
type Service struct {
	Hub    *board.Hub
	NoSync bool
	Now    func() time.Time

	mu       sync.Mutex
	branchMu sync.Mutex // one branch creation at a time
	repos    map[string]*Repo
}

// NewService makes a service over hub.
func NewService(hub *board.Hub, noSync bool) *Service {
	return &Service{Hub: hub, NoSync: noSync, Now: time.Now, repos: map[string]*Repo{}}
}

// Repo returns the repository of a board (opened once, kept).
func (s *Service) Repo(boardID string) (*Repo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.repos[boardID]; r != nil {
		return r, nil
	}
	r, err := OpenRepo(filepath.Join(s.Hub.Dir(), boardID), s.NoSync)
	if err != nil {
		return nil, err
	}
	s.repos[boardID] = r
	return r, nil
}

func cleanMessage(m, fallback string) string {
	m = strings.TrimSpace(m)
	if m == "" {
		return fallback
	}
	if utf8.RuneCountInString(m) > 200 {
		m = string([]rune(m)[:200])
	}
	return m
}

func cleanAuthor(a string) string {
	a = strings.TrimSpace(a)
	if a == "" {
		return "anonim"
	}
	return a
}

func (s *Service) live(boardID, branch string) (*board.Board, error) {
	if branch == "" {
		branch = MainBranch
	}
	return s.Hub.GetBranch(boardID, branch)
}

// prepareLive turns the live state of a board into objects, inside its actor.
func prepareLive(bd *board.Board) (*Prepared, error) {
	var p *Prepared
	var err error
	bd.Inspect(func(st *doc.State) { p, err = Prepare(st) })
	if p == nil && err == nil {
		err = errors.New("board is closed")
	}
	return p, err
}

// Commit records the live state of branch. expect, if not empty, is the head
// the caller last saw; when the branch moved since, the result is a ref_moved
// error and nothing is stored on the ref.
func (s *Service) Commit(boardID, branch, author, message, expect string) (*LogEntry, error) {
	if branch == "" {
		branch = MainBranch
	}
	repo, err := s.Repo(boardID)
	if err != nil {
		return nil, err
	}
	bd, err := s.live(boardID, branch)
	if err != nil {
		return nil, err
	}
	p, err := prepareLive(bd)
	if err != nil {
		return nil, err
	}
	head, err := repo.Refs.Get(branch)
	if err != nil {
		return nil, err
	}
	if expect != "" && Hash(expect) != head {
		return nil, &RefMovedError{Name: branch, Want: Hash(expect), Got: head}
	}
	var parents []Hash
	if head != "" {
		parents = []Hash{head}
	}
	now := s.Now().UnixMilli()
	h, err := repo.Record(p, branch, head, parents, cleanAuthor(author), cleanMessage(message, "Commit"), now)
	if err != nil {
		return nil, err
	}
	c, err := repo.Store.GetCommit(h)
	s.announce(boardID, board.EvCommit, branch, h, c, err)
	return &LogEntry{h, c}, err
}

// announce tells the watchers of a board that a branch head moved (after the ref moved).
func (s *Service) announce(boardID, kind, branch string, h Hash, c Commit, err error) {
	ev := board.VersionEvent{Board: boardID, Kind: kind, Branch: branch, Head: string(h)}
	if err == nil {
		ev.Author, ev.Message, ev.Time = c.Author, c.Message, c.Time
	}
	s.Hub.PublishVersion(ev)
}

// ClampLimit is the log page size every door uses: 50 unless 1..200 is asked.
func ClampLimit(n int) int {
	if n <= 0 || n > 200 {
		return 50
	}
	return n
}

// Log lists the history of a branch (or of a commit hash), newest first.
func (s *Service) Log(boardID, ref string, limit int) ([]LogEntry, error) {
	if ref == "" {
		ref = MainBranch
	}
	repo, err := s.Repo(boardID)
	if err != nil {
		return nil, err
	}
	if !Hash(ref).Valid() {
		head, err := repo.Refs.Get(ref)
		if err != nil {
			return nil, err
		}
		if head == "" {
			return []LogEntry{}, nil // a branch without commits has an empty log
		}
		ref = string(head)
	}
	h, err := repo.Resolve(ref)
	if err != nil {
		return nil, err
	}
	return repo.Log(h, limit)
}

// stateOf loads the committed state of a branch name or commit hash.
func (r *Repo) stateOf(ref string) (*doc.State, error) {
	h, err := r.Resolve(ref)
	if err != nil {
		return nil, err
	}
	c, err := r.Store.GetCommit(h)
	if err != nil {
		return nil, err
	}
	return r.Store.LoadState(c.Tree)
}

// Live is the pseudo ref for "the board as it is now".
const Live = "live"

// Diff lists field level changes from one version to another. Each side is a
// commit hash, a branch name, or "live" (the open board of branch). Empty to
// means live.
func (s *Service) Diff(boardID, branch, from, to string) ([]doc.Change, error) {
	if from == "" {
		return nil, bad("diff needs a from")
	}
	if to == "" {
		to = Live
	}
	repo, err := s.Repo(boardID)
	if err != nil {
		return nil, err
	}
	var a, b *doc.State
	if from != Live {
		if a, err = repo.stateOf(from); err != nil {
			return nil, err
		}
	}
	if to != Live {
		if b, err = repo.stateOf(to); err != nil {
			return nil, err
		}
	}
	if a != nil && b != nil {
		return doc.Diff(a, b), nil
	}
	bd, err := s.live(boardID, branch)
	if err != nil {
		return nil, err
	}
	var out []doc.Change
	ran := false
	bd.Inspect(func(st *doc.State) {
		ran = true
		x, y := a, b
		if x == nil {
			x = st
		}
		if y == nil {
			y = st
		}
		out = doc.Diff(x, y)
	})
	if !ran {
		return nil, errors.New("board is closed")
	}
	return out, nil
}

// RevertResult tells what a revert did.
type RevertResult struct {
	Commit *LogEntry `json:"commit"`
	Ops    int       `json:"ops"` // ops applied to the live board
	Seq    uint64    `json:"seq"`
}

// Revert makes the live board of branch look like version `to` (a commit hash
// or branch name): the difference is applied as ONE transaction, so every
// connected client sees it as a normal commit; history is not rewritten. The
// revert is then recorded as a new commit on top of the branch head.
func (s *Service) Revert(boardID, branch, to, author, message string) (*RevertResult, error) {
	if branch == "" {
		branch = MainBranch
	}
	repo, err := s.Repo(boardID)
	if err != nil {
		return nil, err
	}
	target, err := repo.Resolve(to)
	if err != nil {
		return nil, err
	}
	tc, err := repo.Store.GetCommit(target)
	if err != nil {
		return nil, err
	}
	want, err := repo.Store.LoadState(tc.Tree)
	if err != nil {
		return nil, err
	}
	bd, err := s.live(boardID, branch)
	if err != nil {
		return nil, err
	}
	var prep *Prepared
	var prepErr error
	res, err := bd.Exec(func(st *doc.State, stamp doc.Stamp) ([]doc.Op, error) {
		return doc.Reconcile(st, want.Content(), stamp), nil
	}, func(st *doc.State) { prep, prepErr = Prepare(st) })
	if err != nil {
		return nil, err
	}
	if prepErr != nil || prep == nil {
		return nil, fmt.Errorf("revert applied, but the new version could not be built: %v", prepErr)
	}
	head, err := repo.Refs.Get(branch)
	if err != nil {
		return nil, err
	}
	var parents []Hash
	if head != "" {
		parents = []Hash{head}
	}
	msg := cleanMessage(message, fmt.Sprintf("Revert to %s: %s", target.Short(), tc.Message))
	h, err := repo.Record(prep, branch, head, parents, cleanAuthor(author), msg, s.Now().UnixMilli())
	if err != nil {
		return nil, fmt.Errorf("revert applied to the board, but recording it failed: %w", err)
	}
	c, err := repo.Store.GetCommit(h)
	s.announce(boardID, board.EvRevert, branch, h, c, err)
	return &RevertResult{Commit: &LogEntry{h, c}, Ops: res.Ops, Seq: res.Seq}, err
}
