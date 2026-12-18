// Package board runs one board as an actor: a single goroutine that owns the
// state and the log. Every change from every client goes through its inbox, so
// the order in which changes are accepted (the sequence number) is decided in
// exactly one place.
package board

import (
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/pano-playground/server/internal/doc"
	"github.com/pano-playground/server/internal/wal"
)

// ProtocolVersion is sent in every sync message; see protocol/PROTOCOL.md.
const ProtocolVersion = 1

// Config tunes a board.
type Config struct {
	Dir           string                    // storage directory of this board
	SnapshotEvery int                       // snapshot after this many commits (default 1000)
	HistoryMax    int                       // commits kept in memory for delta resync (default 5000)
	MaxSkew       time.Duration             // refuse stamps this far ahead of the server clock (default 5m)
	NoSync        bool                      // skip fsync (tests only)
	Caps          []string                  // optional features announced in the sync message (e.g. "vc")
	YText         bool                      // accept rich-text updates (card.yupdate) for notes; announced as cap "ytext"
	ReadOnly      bool                      // read replica: transactions are refused, commits arrive through Replicate
	Leader        string                    // replica only: where writes go (gRPC address), sent with every refusal
	LeaderWS      string                    // replica only: optional WebSocket URL of the leader
	OnOpen        func(id string, b *Board) // hub only: called when a main board is opened; must not block or call the hub
	Now           func() time.Time
	Log           *slog.Logger
}

func (c *Config) defaults() {
	if c.SnapshotEvery <= 0 {
		c.SnapshotEvery = 1000
	}
	if c.HistoryMax <= 0 {
		c.HistoryMax = 5000
	}
	if c.MaxSkew <= 0 {
		c.MaxSkew = 5 * time.Minute
	}
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Log == nil {
		c.Log = slog.Default()
	}
}

// Client is one connection as the board sees it. The board writes encoded
// messages to Send without ever blocking: a client that cannot keep up is cut
// off (Send is closed) and is expected to reconnect and resync.
type Client struct {
	ID   string
	Name string
	Send chan []byte
	open bool // owned by the actor

	// Hidden clients (the gRPC door, replicas) receive commits but are not
	// listed in presence and get no cursors. SkipSync clients get no sync
	// message on join: they only write and read their own outcomes.
	Hidden   bool
	SkipSync bool
}

// NewClient makes a client with a send buffer.
func NewClient(id, name string, buf int) *Client {
	return &Client{ID: id, Name: name, Send: make(chan []byte, buf)}
}

type evKind int

const (
	evJoin evKind = iota
	evLeave
	evTxn
	evCursor
	evInspect
	evExec
	evReply
	evRepl
	evReset
)

type event struct {
	kind   evKind
	c      *Client
	since  int64 // join: last seq the client has, -1 for none
	cs     uint64
	ops    []doc.Op
	x, y   *float64
	inspec func(*doc.State)
	exec   *execReq
	raw    []byte
	done   chan struct{}
	repl   *replReq
}

// Board is the handle to a running actor.
type Board struct {
	cfg   Config
	store *wal.Store
	st    *doc.State
	in    chan event
	stop  chan struct{}
	done  chan struct{}
	once  sync.Once

	clients      []*Client
	history      []doc.Commit
	sinceSnap    int
	RecoveredLog *wal.Recovered // what Open found; read-only after Open
}

// Open recovers the board from cfg.Dir and starts its actor.
func Open(cfg Config) (*Board, error) {
	cfg.defaults()
	store, rec, err := wal.Open(cfg.Dir, wal.Options{NoSync: cfg.NoSync})
	if err != nil {
		return nil, err
	}
	b := &Board{
		cfg: cfg, store: store, st: rec.State, history: rec.Tail, RecoveredLog: rec,
		in: make(chan event, 1024), stop: make(chan struct{}), done: make(chan struct{}),
	}
	if rec.DroppedBytes > 0 {
		cfg.Log.Warn("damaged log tail cut", "dir", cfg.Dir, "bytes", rec.DroppedBytes)
	}
	go b.run()
	return b, nil
}

// Close stops the actor and closes the files. Safe to call twice.
func (b *Board) Close() error {
	var err error
	b.once.Do(func() {
		close(b.stop)
		<-b.done
		err = b.store.Close()
	})
	return err
}

func (b *Board) send(ev event) bool {
	select {
	case b.in <- ev:
		return true
	case <-b.done:
		return false
	}
}

// Join registers a client. since is the last seq the client holds, or -1.
func (b *Board) Join(c *Client, since int64) { b.send(event{kind: evJoin, c: c, since: since}) }

// Leave unregisters a client.
func (b *Board) Leave(c *Client) { b.send(event{kind: evLeave, c: c}) }

// Submit queues a transaction. The outcome arrives on c.Send.
func (b *Board) Submit(c *Client, cs uint64, ops []doc.Op) {
	b.send(event{kind: evTxn, c: c, cs: cs, ops: ops})
}

// Cursor relays a pointer position (nil = pointer left). Never stored.
func (b *Board) Cursor(c *Client, x, y *float64) { b.send(event{kind: evCursor, c: c, x: x, y: y}) }

// Inspect runs fn inside the actor with the live state. fn must not keep it.
func (b *Board) Inspect(fn func(*doc.State)) {
	done := make(chan struct{})
	if b.send(event{kind: evInspect, inspec: fn, done: done}) {
		select {
		case <-done:
		case <-b.done:
		}
	}
}

// ServerFunc computes the ops of a server-made transaction from the live state
// (and a stamp that beats everything in it). It runs inside the actor.
type ServerFunc func(st *doc.State, stamp doc.Stamp) ([]doc.Op, error)

type execReq struct {
	fn    ServerFunc
	after func(st *doc.State) // runs inside the actor on the state after the ops, even when there were none
	seq   uint64
	n     int
	err   error
}

// ExecResult is what Exec reports.
type ExecResult struct {
	Seq uint64 // board seq after the transaction
	Ops int    // number of ops committed (0: the board already matched)
}

// Exec runs a server-made transaction (revert, merge) as the single writer:
// fn sees the live state, its ops are validated with server rights, written to
// the WAL, applied and broadcast like any commit. If fn returns an error
// nothing happens. after, if given, sees the state right after the commit and
// before any other transaction can touch it.
func (b *Board) Exec(fn ServerFunc, after func(st *doc.State)) (ExecResult, error) {
	req := &execReq{fn: fn, after: after}
	done := make(chan struct{})
	if !b.send(event{kind: evExec, exec: req, done: done}) {
		return ExecResult{}, errors.New("board is closed")
	}
	select {
	case <-done:
	case <-b.done:
		return ExecResult{}, errors.New("board is closed")
	}
	return ExecResult{Seq: req.seq, Ops: req.n}, req.err
}

func (b *Board) run() {
	defer close(b.done)
	defer func() {
		for _, c := range b.clients {
			b.drop(c)
		}
	}()
	for {
		select {
		case <-b.stop:
			return
		case ev := <-b.in:
			batch := []event{ev}
		drain:
			for len(batch) < 256 {
				select {
				case e := <-b.in:
					batch = append(batch, e)
				default:
					break drain
				}
			}
			b.process(batch)
		}
	}
}

func (b *Board) process(batch []event) {
	var txns []event
	for _, ev := range batch {
		switch ev.kind {
		case evJoin:
			b.join(ev.c, ev.since)
		case evLeave:
			b.leave(ev.c)
		case evCursor:
			b.cursor(ev.c, ev.x, ev.y)
		case evInspect:
			ev.inspec(b.st)
			close(ev.done)
		case evReply:
			b.push(ev.c, ev.raw)
		case evExec:
			// keep arrival order: everything queued before the exec is committed first
			if len(txns) > 0 {
				b.commitBatch(txns)
				txns = nil
			}
			b.execServer(ev.exec)
			close(ev.done)
		case evRepl, evReset:
			if len(txns) > 0 {
				b.commitBatch(txns)
				txns = nil
			}
			if ev.kind == evRepl {
				b.replicate(ev.repl)
			} else {
				b.reset(ev.repl)
			}
			close(ev.done)
		case evTxn:
			txns = append(txns, ev)
		}
	}
	if len(txns) > 0 {
		b.commitBatch(txns)
	}
}

// Reply sends msg to one client (answers to version commands). Never blocks.
func (b *Board) Reply(c *Client, msg []byte) { b.send(event{kind: evReply, c: c, raw: msg}) }

// ---- messages ----

type syncMsg struct {
	T       string       `json:"t"`
	V       int          `json:"v"`
	Mode    string       `json:"mode"`
	Seq     uint64       `json:"seq"`
	You     string       `json:"you"`
	State   *doc.State   `json:"state,omitempty"`
	Commits []doc.Commit `json:"commits,omitempty"`
	Caps    []string     `json:"caps,omitempty"`
}

type peer struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err) // our own message types always marshal
	}
	return b
}

// push queues msg for c; a full buffer cuts the client off.
func (b *Board) push(c *Client, msg []byte) {
	if !c.open {
		return
	}
	select {
	case c.Send <- msg:
	default:
		b.cfg.Log.Warn("slow client cut off", "client", c.ID)
		b.drop(c)
	}
}

func (b *Board) drop(c *Client) {
	if !c.open {
		return
	}
	c.open = false
	close(c.Send)
	for i, x := range b.clients {
		if x == c {
			b.clients = append(b.clients[:i], b.clients[i+1:]...)
			break
		}
	}
}

func (b *Board) broadcast(msg []byte, except *Client) {
	for _, c := range append([]*Client(nil), b.clients...) {
		if c != except {
			b.push(c, msg)
		}
	}
}

func (b *Board) presence() {
	peers := make([]peer, 0, len(b.clients))
	for _, c := range b.clients {
		if !c.Hidden {
			peers = append(peers, peer{c.ID, c.Name})
		}
	}
	b.broadcastVisible(mustJSON(map[string]any{"t": "presence", "peers": peers}), nil)
}

// broadcastVisible is broadcast for presence and cursors: hidden clients are skipped.
func (b *Board) broadcastVisible(msg []byte, except *Client) {
	for _, c := range append([]*Client(nil), b.clients...) {
		if c != except && !c.Hidden {
			b.push(c, msg)
		}
	}
}

// ---- events ----

func (b *Board) join(c *Client, since int64) {
	c.open = true
	b.clients = append(b.clients, c)
	head := b.st.Seq
	if c.SkipSync {
		return
	}
	first := head + 1 // first seq still available as a delta
	if len(b.history) > 0 {
		first = b.history[0].Seq
	}
	if since >= 0 && uint64(since) >= first-1 && uint64(since) <= head {
		var tail []doc.Commit
		if len(b.history) > 0 {
			tail = b.history[uint64(since)+1-first:]
		}
		b.push(c, mustJSON(syncMsg{T: "sync", V: ProtocolVersion, Mode: "delta", Seq: head, You: c.ID, Commits: tail, Caps: b.caps()}))
	} else {
		b.push(c, mustJSON(syncMsg{T: "sync", V: ProtocolVersion, Mode: "snapshot", Seq: head, You: c.ID, State: b.st, Caps: b.caps()}))
	}
	if !c.Hidden {
		b.presence()
	}
}

func (b *Board) leave(c *Client) {
	if !c.open {
		return
	}
	b.drop(c)
	if c.Hidden {
		return
	}
	b.presence()
	b.broadcastVisible(mustJSON(map[string]any{"t": "cursor", "id": c.ID, "x": nil, "y": nil}), nil)
}

func (b *Board) cursor(c *Client, x, y *float64) {
	if !c.open || c.Hidden {
		return
	}
	b.broadcastVisible(mustJSON(map[string]any{"t": "cursor", "id": c.ID, "x": x, "y": y}), c)
}

var errStorage = errors.New("storage error")

// ErrReadOnly is the refusal a read replica gives to every write.
var ErrReadOnly = errors.New("read-only replica: send writes to the leader")
var errReadOnly = ErrReadOnly

func (b *Board) commitBatch(txns []event) {
	if b.cfg.ReadOnly {
		for _, ev := range txns {
			b.reject(ev, errReadOnly)
		}
		return
	}
	now := b.cfg.Now()
	lim := doc.DefaultLimits
	lim.MaxWall = now.Add(b.cfg.MaxSkew).UnixMilli()
	lim.YText = b.cfg.YText
	v := doc.NewValidator(b.st, lim)

	type outcome struct {
		ev  event
		err error
	}
	var commits []doc.Commit
	var rejected []outcome
	next := b.st.Seq
	for _, ev := range txns {
		if !ev.c.open {
			continue // sender is gone; nothing to answer, nothing to apply
		}
		ops, err := v.Check(ev.c.ID, ev.cs, ev.ops)
		if err != nil {
			rejected = append(rejected, outcome{ev, err})
			continue
		}
		next++
		commits = append(commits, doc.Commit{Seq: next, Client: ev.c.ID, CS: ev.cs, At: now.UnixMilli(), Ops: ops})
	}

	// 1. durable first
	if len(commits) > 0 {
		if err := b.store.Append(commits); err != nil {
			b.cfg.Log.Error("wal append failed", "err", err)
			for _, ev := range txns {
				b.reject(ev, errStorage)
			}
			return
		}
	}
	// 2. then apply and 3. publish
	for _, c := range commits {
		b.st.ApplyCommit(c)
		b.history = append(b.history, c)
		b.broadcast(mustJSON(map[string]any{"t": "commit", "commit": c}), nil)
	}
	for _, r := range rejected {
		if errors.Is(r.err, doc.ErrDuplicate) {
			b.push(r.ev.c, mustJSON(map[string]any{"t": "ack", "cs": r.ev.cs, "dup": true}))
		} else {
			b.reject(r.ev, r.err)
		}
	}
	b.afterCommits(len(commits))
}

// afterCommits trims the in-memory history and snapshots when it is time.
func (b *Board) afterCommits(n int) {
	if over := len(b.history) - 2*b.cfg.HistoryMax; over > 0 {
		b.history = append([]doc.Commit(nil), b.history[over+b.cfg.HistoryMax:]...)
	}
	b.sinceSnap += n
	if b.sinceSnap >= b.cfg.SnapshotEvery {
		b.snapshot()
	}
}

// serverLimits: a revert of a big board is one transaction, so the op count is
// not capped; stamps are the server's own and need no skew check.
var serverLimits = doc.Limits{MaxOps: 1 << 20, MaxFieldBytes: doc.DefaultLimits.MaxFieldBytes}

func (b *Board) execServer(r *execReq) {
	if b.cfg.ReadOnly {
		r.err = errReadOnly
		return
	}
	now := b.cfg.Now()
	ops, err := r.fn(b.st, doc.NextServerStamp(b.st, now.UnixMilli()))
	if err != nil {
		r.err = err
		return
	}
	if len(ops) > 0 {
		ops, err = doc.NewServerValidator(b.st, serverLimits).Check(doc.ServerClient, 0, ops)
		if err != nil {
			r.err = err
			return
		}
		c := doc.Commit{Seq: b.st.Seq + 1, Client: doc.ServerClient, At: now.UnixMilli(), Ops: ops}
		if err := b.store.Append([]doc.Commit{c}); err != nil {
			b.cfg.Log.Error("wal append failed", "err", err)
			r.err = errStorage
			return
		}
		b.st.ApplyCommit(c)
		b.history = append(b.history, c)
		b.broadcast(mustJSON(map[string]any{"t": "commit", "commit": c}), nil)
		b.afterCommits(1)
		r.n = len(ops)
	}
	r.seq = b.st.Seq
	if r.after != nil {
		r.after(b.st)
	}
}

func (b *Board) reject(ev event, err error) {
	m := map[string]any{"t": "reject", "cs": ev.cs, "reason": err.Error()}
	if errors.Is(err, errReadOnly) {
		m["readonly"] = true
		m["leader"] = b.cfg.Leader
		if b.cfg.LeaderWS != "" {
			m["leaderWs"] = b.cfg.LeaderWS
		}
	}
	b.push(ev.c, mustJSON(m))
}

// caps are the optional features announced in the sync message.
func (b *Board) caps() []string {
	if !b.cfg.ReadOnly {
		if b.cfg.YText {
			return append(append([]string(nil), b.cfg.Caps...), "ytext")
		}
		return b.cfg.Caps
	}
	return append(append([]string(nil), b.cfg.Caps...), "readonly")
}

func (b *Board) snapshot() {
	b.st.PruneClients(b.cfg.Now().Add(-24 * time.Hour).UnixMilli())
	if err := b.store.Snapshot(b.st); err != nil {
		b.cfg.Log.Error("snapshot failed", "err", err)
		return
	}
	b.sinceSnap = 0
}
