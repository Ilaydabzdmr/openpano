package board

import "sync"

// Version event kinds. Every one means "the history of this board changed":
// a branch head moved (commit, revert, merge), a branch appeared, or the
// subscriber missed some events and should reload ("resync").
const (
	EvCommit = "commit"
	EvRevert = "revert"
	EvMerge  = "merge"
	EvBranch = "branch"
	EvResync = "resync"
)

// VersionEvent tells that the history of a board changed. It names no data
// beyond the new head: the receiver asks for the log and the branch list.
type VersionEvent struct {
	Board   string `json:"board"`
	Kind    string `json:"kind"`
	Branch  string `json:"branch,omitempty"`
	Head    string `json:"head,omitempty"` // commit hash the branch points to now
	Author  string `json:"author,omitempty"`
	Message string `json:"message,omitempty"`
	Time    int64  `json:"time,omitempty"` // ms
}

const watchBuffer = 64

// watcher is one subscriber. When its buffer is full events are dropped and
// one "resync" is queued as soon as there is room, so a slow watcher never
// holds anyone up and never stays silently out of date.
type watcher struct {
	board string
	ch    chan VersionEvent
	lost  bool
}

// Watchers fans version events out to subscribers of a board. The Hub owns one.
type Watchers struct {
	mu   sync.Mutex
	subs map[*watcher]struct{}
}

// Publish hands ev to every watcher of ev.Board without blocking.
func (w *Watchers) Publish(ev VersionEvent) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for s := range w.subs {
		if s.board != ev.Board {
			continue
		}
		if s.lost {
			select {
			case s.ch <- VersionEvent{Board: ev.Board, Kind: EvResync}:
				s.lost = false
			default:
			}
		}
		select {
		case s.ch <- ev:
		default:
			s.lost = true
		}
	}
}

// Watch returns a channel of the version events of one board and a function
// that ends the subscription (the channel is not closed; stop reading after cancel).
func (w *Watchers) Watch(boardID string) (<-chan VersionEvent, func()) {
	s := &watcher{board: boardID, ch: make(chan VersionEvent, watchBuffer)}
	w.mu.Lock()
	if w.subs == nil {
		w.subs = map[*watcher]struct{}{}
	}
	w.subs[s] = struct{}{}
	w.mu.Unlock()
	return s.ch, func() {
		w.mu.Lock()
		delete(w.subs, s)
		w.mu.Unlock()
	}
}
