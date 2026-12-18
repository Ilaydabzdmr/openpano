package board

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sync"
)

var idRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Hub opens boards on demand and keeps each one running. A board lives until
// the process ends (no idle unloading in M1).
type Hub struct {
	cfg    Config // Dir is the root; each board gets a sub directory
	mu     sync.Mutex
	boards map[string]*Board
	events Watchers
}

// NewHub creates a hub storing boards under cfg.Dir.
func NewHub(cfg Config) *Hub { return &Hub{cfg: cfg, boards: map[string]*Board{}} }

// Get returns the running board with that id, opening (and recovering) it if needed.
func (h *Hub) Get(id string) (*Board, error) {
	if !idRe.MatchString(id) {
		return nil, errors.New("bad board id")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if b := h.boards[id]; b != nil {
		return b, nil
	}
	cfg := h.cfg
	cfg.Dir = filepath.Join(h.cfg.Dir, id)
	b, err := Open(cfg)
	if err != nil {
		return nil, err
	}
	h.boards[id] = b
	if h.cfg.OnOpen != nil {
		h.cfg.OnOpen(id, b)
	}
	return b, nil
}

// Existing lists the boards that have a directory under the hub root.
func (h *Hub) Existing() []string {
	ents, _ := os.ReadDir(h.cfg.Dir)
	var ids []string
	for _, e := range ents {
		if e.IsDir() && idRe.MatchString(e.Name()) {
			ids = append(ids, e.Name())
		}
	}
	return ids
}

// Dir is the root directory of all boards.
func (h *Hub) Dir() string { return h.cfg.Dir }

// ValidID reports whether s is usable as a board or branch id.
func ValidID(s string) bool { return idRe.MatchString(s) }

// ErrNoBranch is returned for a branch that was never created.
var ErrNoBranch = errors.New("no such branch")

// BranchDir is where the live board of a branch keeps its WAL and snapshot.
// The main branch is the board itself.
func BranchDir(root, board, branch string) string {
	if branch == "" || branch == "main" {
		return filepath.Join(root, board)
	}
	return filepath.Join(root, board, "branches", branch)
}

// GetBranch returns the live board of a branch ("" or "main" is the board
// itself). A branch other than main must have been created first; opening one
// that does not exist is an error, never a silent new board.
func (h *Hub) GetBranch(id, branch string) (*Board, error) {
	if branch == "" || branch == "main" {
		return h.Get(id)
	}
	if !idRe.MatchString(id) || !idRe.MatchString(branch) {
		return nil, errors.New("bad board or branch id")
	}
	key := id + "/" + branch
	h.mu.Lock()
	defer h.mu.Unlock()
	if b := h.boards[key]; b != nil {
		return b, nil
	}
	dir := BranchDir(h.cfg.Dir, id, branch)
	if _, err := os.Stat(dir); err != nil {
		return nil, ErrNoBranch
	}
	cfg := h.cfg
	cfg.Dir = dir
	b, err := Open(cfg)
	if err != nil {
		return nil, err
	}
	h.boards[key] = b
	return b, nil
}

// Close stops every board.
func (h *Hub) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, b := range h.boards {
		_ = b.Close()
	}
	h.boards = map[string]*Board{}
}

// PublishVersion tells every watcher of ev.Board that its history changed.
// The vcs service calls it on the leader; a replica's follower calls it with
// what the leader sent.
func (h *Hub) PublishVersion(ev VersionEvent) { h.events.Publish(ev) }

// WatchVersions subscribes to the version events of a board (see Watchers.Watch).
func (h *Hub) WatchVersions(boardID string) (<-chan VersionEvent, func()) {
	return h.events.Watch(boardID)
}
