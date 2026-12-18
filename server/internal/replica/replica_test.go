package replica

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/doc"
	grpcgate "github.com/pano-playground/server/internal/grpc"
	"github.com/pano-playground/server/internal/ws"
)

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// leader is a panod in miniature: hub + gRPC door on a real TCP port, so it can be killed and restarted on the same address.
type leader struct {
	dir  string
	addr string
	hub  *board.Hub
	g    *grpc.Server
}

func startLeader(t *testing.T, dir, addr string) *leader {
	t.Helper()
	hub := board.NewHub(board.Config{Dir: dir, NoSync: true, SnapshotEvery: 5, Log: quiet()})
	lis, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	g := grpcgate.NewGRPC(&grpcgate.Server{Hub: hub, Logger: quiet()})
	go g.Serve(lis)
	l := &leader{dir: dir, addr: lis.Addr().String(), hub: hub, g: g}
	t.Cleanup(l.stop)
	return l
}

func (l *leader) stop() {
	l.g.Stop()
	l.hub.Close()
}

var clock atomic.Int64

func write(t *testing.T, l *leader, client string, cs uint64, ops ...doc.Op) {
	t.Helper()
	bd, err := l.hub.Get("room")
	if err != nil {
		t.Fatal(err)
	}
	c := board.NewClient(client, client, 64)
	c.Hidden, c.SkipSync = true, true
	bd.Join(c, -1)
	defer bd.Leave(c)
	bd.Submit(c, cs, ops)
	select {
	case raw := <-c.Send:
		if strings.Contains(string(raw), `"reject"`) {
			t.Fatalf("leader rejected: %s", raw)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no answer from leader")
	}
}

func card(client, id string, n int) doc.Op {
	if clock.Load() == 0 {
		clock.CompareAndSwap(0, time.Now().UnixMilli())
	}
	return doc.Op{Type: doc.OpCardCreate, ID: id, Kind: "note", Stamp: doc.Stamp{Wall: clock.Add(1), Client: client},
		Fields: map[string]json.RawMessage{"text": json.RawMessage(`"n` + string(rune('0'+n%10)) + `"`)}}
}

type rep struct {
	hub *board.Hub
	f   *Follower
}

func startReplica(t *testing.T, dir, leaderAddr string) *rep {
	t.Helper()
	conn, err := grpc.NewClient(leaderAddr, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	f := New(conn, quiet())
	f.MaxBackoff = 100 * time.Millisecond
	hub := board.NewHub(board.Config{Dir: dir, NoSync: true, ReadOnly: true, Leader: leaderAddr, OnOpen: f.Follow, Log: quiet()})
	r := &rep{hub: hub, f: f}
	t.Cleanup(func() { f.Stop(); hub.Close(); conn.Close() })
	return r
}

// state returns the state of a board as JSON, for comparing leader and replica.
func state(t *testing.T, h *board.Hub) string {
	t.Helper()
	bd, err := h.Get("room")
	if err != nil {
		t.Fatal(err)
	}
	var s string
	bd.Inspect(func(st *doc.State) {
		b, _ := json.Marshal(st)
		s = string(b)
	})
	return s
}

// converge waits until leader and replica hold the same seq and the same state.
func converge(t *testing.T, l *leader, r *rep) {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for {
		ls, rs := state(t, l.hub), state(t, r.hub)
		if ls == rs {
			return
		}
		if time.Now().After(deadline) {
			var a, b doc.State
			_ = json.Unmarshal([]byte(ls), &a)
			_ = json.Unmarshal([]byte(rs), &b)
			t.Fatalf("no convergence: leader seq %d cards %d, replica seq %d cards %d", a.Seq, len(a.Cards), b.Seq, len(b.Cards))
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestReplicaConvergesWithLeader(t *testing.T) {
	l := startLeader(t, t.TempDir(), "127.0.0.1:0")
	for i := 1; i <= 3; i++ { // history that exists before the replica starts
		write(t, l, "w", uint64(i), card("w", "pre"+itoa(int64(i)), i))
	}
	r := startReplica(t, t.TempDir(), l.addr)
	if _, err := r.hub.Get("room"); err != nil { // first use starts following
		t.Fatal(err)
	}
	converge(t, l, r)
	for i := 4; i <= 20; i++ { // live commits, past the leader's snapshot threshold
		write(t, l, "w", uint64(i), card("w", "live"+itoa(int64(i)), i))
	}
	converge(t, l, r)
	bd, _ := r.hub.Get("room")
	if bd.Seq() != 20 {
		t.Fatalf("replica seq %d", bd.Seq())
	}
}

func TestReplicaSurvivesLeaderKillAndRestart(t *testing.T) {
	ldir := t.TempDir()
	l := startLeader(t, ldir, "127.0.0.1:0")
	addr := l.addr
	r := startReplica(t, t.TempDir(), addr)
	r.hub.Get("room")
	for i := 1; i <= 12; i++ {
		write(t, l, "w", uint64(i), card("w", "a"+itoa(int64(i)), i))
	}
	converge(t, l, r)

	l.stop() // kill the leader
	time.Sleep(300 * time.Millisecond)
	l2 := startLeader(t, ldir, addr) // same data, same address
	// the leader's in-memory history is gone after restart (only the WAL tail is back),
	// so the replica may get a snapshot or a delta; either way it must catch up
	for i := 13; i <= 30; i++ {
		write(t, l2, "w", uint64(i), card("w", "b"+itoa(int64(i)), i))
	}
	converge(t, l2, r)
	bd, _ := r.hub.Get("room")
	if bd.Seq() != 30 {
		t.Fatalf("replica seq %d", bd.Seq())
	}
}

func TestReplicaRestartContinuesFromItsOwnSeq(t *testing.T) {
	l := startLeader(t, t.TempDir(), "127.0.0.1:0")
	rdir := t.TempDir()
	r := startReplica(t, rdir, l.addr)
	r.hub.Get("room")
	for i := 1; i <= 4; i++ {
		write(t, l, "w", uint64(i), card("w", "a"+itoa(int64(i)), i))
	}
	converge(t, l, r)
	r.f.Stop()
	r.hub.Close()
	for i := 5; i <= 8; i++ { // writes while the replica is down
		write(t, l, "w", uint64(i), card("w", "a"+itoa(int64(i)), i))
	}
	r2 := startReplica(t, rdir, l.addr)
	// a replica that restarts follows the boards it already has on disk
	for _, id := range r2.hub.Existing() {
		r2.hub.Get(id)
	}
	converge(t, l, r2)
	bd, _ := r2.hub.Get("room")
	if bd.Seq() != 8 {
		t.Fatalf("seq %d", bd.Seq())
	}
}

func TestReplicaServesWebSocketReadsAndRefusesWrites(t *testing.T) {
	l := startLeader(t, t.TempDir(), "127.0.0.1:0")
	write(t, l, "w", 1, card("w", "seed", 1))
	r := startReplica(t, t.TempDir(), l.addr)
	srv := httptest.NewServer(&ws.Handler{Hub: r.hub, OriginPatterns: []string{"*"}, Log: quiet()})
	t.Cleanup(srv.Close)

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/?board=room", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	hello, _ := json.Marshal(map[string]any{"t": "hello", "v": 1, "client": "web1", "name": "web"})
	_ = c.Write(ctx, websocket.MessageText, hello)
	read := func(typ string) map[string]any {
		for {
			_, b, err := c.Read(ctx)
			if err != nil {
				t.Fatalf("waiting for %s: %v", typ, err)
			}
			var m map[string]any
			_ = json.Unmarshal(b, &m)
			if m["t"] == typ {
				return m
			}
		}
	}
	m := read("sync")
	if caps, _ := m["caps"].([]any); !reflect.DeepEqual(caps, []any{"readonly"}) {
		t.Fatalf("caps %v", m["caps"])
	}
	// reads: a commit on the leader reaches the web client through the replica
	write(t, l, "w", 2, card("w", "later", 2))
	if cm := read("commit")["commit"].(map[string]any); cm["client"] != "w" {
		t.Fatalf("commit %v", cm)
	}
	// writes: refused, with a pointer to the leader
	txn := `{"t":"txn","cs":1,"ops":[{"type":"card.create","id":"mine","kind":"note","stamp":{"w":` + itoa(time.Now().UnixMilli()) + `,"c":0,"n":"web1"}}]}`
	_ = c.Write(ctx, websocket.MessageText, []byte(txn))
	rj := read("reject")
	if rj["readonly"] != true || rj["leader"] != l.addr {
		t.Fatalf("reject %v", rj)
	}
	bd, _ := r.hub.Get("room")
	var has bool
	bd.Inspect(func(st *doc.State) { _, has = st.Cards["mine"] })
	if has {
		t.Fatal("replica accepted a write")
	}
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }

// A new replica that asks for history the leader no longer holds in memory
// (it snapshotted and restarted) gets a snapshot and still ends up identical.
func TestReplicaBootstrapsFromSnapshot(t *testing.T) {
	ldir := t.TempDir()
	l := startLeader(t, ldir, "127.0.0.1:0")
	addr := l.addr
	for i := 1; i <= 12; i++ { // SnapshotEvery is 5: the WAL is trimmed twice
		write(t, l, "w", uint64(i), card("w", "s"+itoa(int64(i)), i))
	}
	l.stop()
	l2 := startLeader(t, ldir, addr)
	r := startReplica(t, t.TempDir(), addr)
	r.hub.Get("room")
	converge(t, l2, r)
	// the bootstrap went through Reset, so the replica's own restart still has everything
	bd, _ := r.hub.Get("room")
	if bd.Seq() != 12 {
		t.Fatalf("seq %d", bd.Seq())
	}
	write(t, l2, "w", 13, card("w", "s13", 13))
	converge(t, l2, r)
}

// Column and table cards reach the replica with their nesting and cell fields.
func TestReplicaCarriesNestingAndTableFields(t *testing.T) {
	l := startLeader(t, t.TempDir(), "127.0.0.1:0")
	card("w", "warm", 0) // starts the shared clock
	mk := func(id, kind string, f map[string]string) doc.Op {
		fs := map[string]json.RawMessage{}
		for k, v := range f {
			fs[k] = json.RawMessage(v)
		}
		return doc.Op{Type: doc.OpCardCreate, ID: id, Kind: kind, Stamp: doc.Stamp{Wall: clock.Add(1), Client: "w"}, Fields: fs}
	}
	write(t, l, "w", 1, mk("col", "column", nil), mk("n1", "note", map[string]string{"parent": `"col"`, "order": `"V"`}),
		mk("tb", "table", map[string]string{"row.r1": `"V"`, "col.c1": `"V"`, "cell.r1.c1": `"x"`}))
	r := startReplica(t, t.TempDir(), l.addr)
	if _, err := r.hub.Get("room"); err != nil {
		t.Fatal(err)
	}
	converge(t, l, r)
	bd, _ := r.hub.Get("room")
	bd.Inspect(func(s *doc.State) {
		if c := s.Children("col"); len(c) != 1 || c[0] != "n1" || s.Cell("tb", "r1", "c1") != "x" {
			t.Errorf("replica: children %v cell %q", c, s.Cell("tb", "r1", "c1"))
		}
	})
}

// Strokes and lines reach the replica; a deleted stroke is deleted there too.
func TestReplicaCarriesStrokesAndLines(t *testing.T) {
	l := startLeader(t, t.TempDir(), "127.0.0.1:0")
	card("w", "warm", 0)
	mk := func(id, kind string, f map[string]string) doc.Op {
		fs := map[string]json.RawMessage{}
		for k, v := range f {
			fs[k] = json.RawMessage(v)
		}
		return doc.Op{Type: doc.OpCardCreate, ID: id, Kind: kind, Stamp: doc.Stamp{Wall: clock.Add(1), Client: "w"}, Fields: fs}
	}
	stroke := func(n string) string { return `{"c":"#000","w":2,"p":[` + n + `,` + n + `,9,9]}` }
	write(t, l, "w", 1, mk("sk", "sketch", map[string]string{"strokes.a": stroke("1"), "strokes.b": stroke("2")}),
		mk("ln", "line", map[string]string{"x1": `0`, "y1": `0`, "x2": `9`, "y2": `9`, "endArrow": `true`}))
	write(t, l, "w", 2, doc.Op{Type: doc.OpCardSet, ID: "sk", Stamp: doc.Stamp{Wall: clock.Add(1), Client: "w"}, Fields: map[string]json.RawMessage{"strokes.b": json.RawMessage(`""`)}})
	r := startReplica(t, t.TempDir(), l.addr)
	if _, err := r.hub.Get("room"); err != nil {
		t.Fatal(err)
	}
	converge(t, l, r)
	bd, _ := r.hub.Get("room")
	bd.Inspect(func(s *doc.State) {
		if k := s.Strokes("sk"); len(k) != 1 || k[0].ID != "a" || string(s.Cards["ln"].Fields["endArrow"].Value) != "true" {
			t.Errorf("replica strokes %+v", k)
		}
	})
}

// A watcher on the replica hears version events published on the leader.
func TestReplicaForwardsVersionEvents(t *testing.T) {
	l := startLeader(t, t.TempDir(), "127.0.0.1:0")
	r := startReplica(t, t.TempDir(), l.addr)
	r.f.Publish = r.hub.PublishVersion
	write(t, l, "a", 1, card("a", "c1", 1))
	if _, err := r.hub.Get("room"); err != nil {
		t.Fatal(err)
	}
	ch, cancel := r.hub.WatchVersions("room")
	defer cancel()
	deadline := time.After(5 * time.Second)
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case ev := <-ch:
			if ev.Kind == board.EvCommit && ev.Head == "h1" && ev.Message == "m" {
				return
			}
		case <-tick.C:
			l.hub.PublishVersion(board.VersionEvent{Board: "room", Kind: board.EvCommit, Branch: "main", Head: "h1", Message: "m"})
		case <-deadline:
			t.Fatal("replica never heard the leader's event")
		}
	}
}
