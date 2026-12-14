package board

import (
	"errors"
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
