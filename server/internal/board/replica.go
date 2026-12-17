package board

import (
	"errors"
	"fmt"

	"github.com/pano-playground/server/internal/doc"
)

// This file is the replica side of the board actor. A read replica is a board
// with Config.ReadOnly: it never decides a sequence number. The leader's
// commits arrive with their seq and are written, applied and broadcast in the
// same actor, so everything that works for a leader (delta resync, WAL,
// snapshots, slow client cut-off, even serving another replica) works here.

type replReq struct {
	commit doc.Commit
	state  *doc.State
	err    error
}

// ErrGap is returned by Replicate when the commit is not the next one.
var ErrGap = errors.New("replicated commit does not follow the board seq")

// Replicate applies one commit that the leader already accepted. It is
// refused unless the board is read-only and commit.Seq is exactly Seq()+1.
// A commit at or below the current seq is a harmless repeat and is skipped.
func (b *Board) Replicate(c doc.Commit) error {
	req := &replReq{commit: c}
	if err := b.wait(evRepl, req); err != nil {
		return err
	}
	return req.err
}

// Reset replaces the whole state with st (a snapshot from the leader) and
// cuts every connected client off so that it resyncs from the new state.
func (b *Board) Reset(st *doc.State) error {
	req := &replReq{state: st}
	if err := b.wait(evReset, req); err != nil {
		return err
	}
	return req.err
}

// Seq returns the sequence number of the last commit.
func (b *Board) Seq() uint64 {
	var s uint64
	b.Inspect(func(st *doc.State) { s = st.Seq })
	return s
}

func (b *Board) wait(kind evKind, req *replReq) error {
	done := make(chan struct{})
	if !b.send(event{kind: kind, repl: req, done: done}) {
		return errors.New("board is closed")
	}
	select {
	case <-done:
		return nil
	case <-b.done:
		return errors.New("board is closed")
	}
}

func (b *Board) replicate(r *replReq) {
	if !b.cfg.ReadOnly {
		r.err = errors.New("only a read-only board takes replicated commits")
		return
	}
	c := r.commit
	if c.Seq <= b.st.Seq {
		return
	}
	if c.Seq != b.st.Seq+1 {
		r.err = fmt.Errorf("%w: have %d, got %d", ErrGap, b.st.Seq, c.Seq)
		return
	}
	if err := b.store.Append([]doc.Commit{c}); err != nil {
		b.cfg.Log.Error("wal append failed", "err", err)
		r.err = errStorage
		return
	}
	b.st.ApplyCommit(c)
	b.history = append(b.history, c)
	b.broadcast(mustJSON(map[string]any{"t": "commit", "commit": c}), nil)
	b.afterCommits(1)
}

func (b *Board) reset(r *replReq) {
	if !b.cfg.ReadOnly {
		r.err = errors.New("only a read-only board can be reset")
		return
	}
	st := r.state
	st.Normalize()
	if err := b.store.Snapshot(st); err != nil {
		b.cfg.Log.Error("snapshot failed", "err", err)
		r.err = errStorage
		return
	}
	b.st = st
	b.history = nil
	b.sinceSnap = 0
	for _, c := range append([]*Client(nil), b.clients...) {
		b.drop(c)
	}
}

// Clients returns how many clients are joined right now (for tests and metrics).
func (b *Board) Clients() int {
	n := 0
	b.Inspect(func(*doc.State) { n = len(b.clients) })
	return n
}
