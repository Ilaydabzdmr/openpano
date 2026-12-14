package board

import (
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/pano-playground/server/internal/doc"
)

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func testCfg(dir string) Config {
	return Config{Dir: dir, NoSync: true, Log: quiet(), SnapshotEvery: 1000}
}

func openBoard(t *testing.T, cfg Config) *Board {
	t.Helper()
	b, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { b.Close() })
	return b
}

type msg struct {
	T       string          `json:"t"`
	Mode    string          `json:"mode"`
	Seq     uint64          `json:"seq"`
	CS      uint64          `json:"cs"`
	Dup     bool            `json:"dup"`
	Reason  string          `json:"reason"`
	State   *doc.State      `json:"state"`
	Commits []doc.Commit    `json:"commits"`
	Commit  *doc.Commit     `json:"commit"`
	Peers   json.RawMessage `json:"peers"`
	ID      string          `json:"id"`
	X       *float64        `json:"x"`
}

func next(t *testing.T, c *Client) msg {
	t.Helper()
	select {
	case b, ok := <-c.Send:
		if !ok {
			t.Fatal("client was cut off")
		}
		var m msg
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatal(err)
		}
		return m
	case <-time.After(3 * time.Second):
		t.Fatal("timeout waiting for a message")
	}
	return msg{}
}

// until reads messages until one of type typ shows up.
func until(t *testing.T, c *Client, typ string) msg {
	t.Helper()
	for {
		if m := next(t, c); m.T == typ {
			return m
		}
	}
}

var clock int64 = time.Now().UnixMilli()

func stampFor(client string) doc.Stamp {
	clock++
	return doc.Stamp{Wall: clock, Client: client}
}

func mkCreate(client, id string, fields map[string]string) doc.Op {
	f := map[string]json.RawMessage{}
	for k, v := range fields {
		f[k] = json.RawMessage(v)
	}
	return doc.Op{Type: doc.OpCardCreate, ID: id, Kind: "note", Stamp: stampFor(client), Fields: f}
}

func mkSet(client, id, field, val string) doc.Op {
	return doc.Op{Type: doc.OpCardSet, ID: id, Stamp: stampFor(client), Fields: map[string]json.RawMessage{field: json.RawMessage(val)}}
}

func join(t *testing.T, b *Board, id string, since int64) *Client {
	t.Helper()
	c := NewClient(id, id, 256)
	b.Join(c, since)
	until(t, c, "sync")
	return c
}

func stateJSON(b *Board) string {
	var s string
	b.Inspect(func(st *doc.State) { x, _ := st.Marshal(); s = string(x) })
	return s
}

func TestEveryClientSeesTheSameTotalOrder(t *testing.T) {
	b := openBoard(t, testCfg(t.TempDir()))
	a, c := join(t, b, "A", -1), join(t, b, "B", -1)
	// both submit "at the same time"; the board decides the order
	b.Submit(a, 1, []doc.Op{mkCreate("A", "x", nil)})
	b.Submit(c, 1, []doc.Op{mkCreate("B", "y", nil)})
	b.Submit(a, 2, []doc.Op{mkSet("A", "x", "text", `"hi"`)})

	var seqA, seqB []string
	collect := func(cl *Client, out *[]string) {
		for len(*out) < 3 {
			m := until(t, cl, "commit")
			*out = append(*out, fmt.Sprintf("%d:%s:%d", m.Commit.Seq, m.Commit.Client, m.Commit.CS))
		}
	}
	collect(a, &seqA)
	collect(c, &seqB)
	if strings.Join(seqA, ",") != strings.Join(seqB, ",") {
		t.Errorf("orders differ: %v vs %v", seqA, seqB)
	}
	for i, s := range seqA {
		if !strings.HasPrefix(s, fmt.Sprintf("%d:", i+1)) {
			t.Errorf("seq not contiguous: %v", seqA)
		}
	}
}

func TestTransactionIsAllOrNothing(t *testing.T) {
	b := openBoard(t, testCfg(t.TempDir()))
	a := join(t, b, "A", -1)
	good := []doc.Op{
		mkCreate("A", "c1", nil), mkCreate("A", "c2", nil),
		{Type: doc.OpEdgeCreate, ID: "e1", From: "c1", To: "c2", Stamp: stampFor("A")},
	}
	b.Submit(a, 1, good)
	if m := until(t, a, "commit"); len(m.Commit.Ops) != 3 {
		t.Fatalf("commit has %d ops", len(m.Commit.Ops))
	}
	before := stateJSON(b)
	bad := []doc.Op{
		mkCreate("A", "c3", nil), // would be fine on its own
		mkSet("A", "c1", "text", `"changed"`),
		{Type: doc.OpEdgeCreate, ID: "e2", From: "c3", To: "ghost", Stamp: stampFor("A")}, // fails
	}
	b.Submit(a, 2, bad)
	if m := until(t, a, "reject"); m.CS != 2 || !strings.Contains(m.Reason, "op 2") {
		t.Errorf("reject = %+v", m)
	}
	if after := stateJSON(b); after != before {
		t.Errorf("rejected transaction changed the board:\n%s\n%s", before, after)
	}
	// the board still works and the rejected card id is free
	b.Submit(a, 3, []doc.Op{mkCreate("A", "c3", nil)})
	if m := until(t, a, "commit"); m.Commit.Seq != 2 {
		t.Errorf("seq after reject = %d, want 2 (rejects consume no seq)", m.Commit.Seq)
	}
}

func TestDeleteEditRaceKeepsCardDeleted(t *testing.T) {
	b := openBoard(t, testCfg(t.TempDir()))
	a, c := join(t, b, "A", -1), join(t, b, "B", -1)
	b.Submit(a, 1, []doc.Op{mkCreate("A", "x", map[string]string{"text": `"v1"`})})
	until(t, c, "commit")
	// B edits (stamp taken first = older), A deletes; the delete reaches the board first
	edit := mkSet("B", "x", "text", `"edit from B"`)
	del := doc.Op{Type: doc.OpCardDelete, ID: "x", Stamp: stampFor("A")}
	b.Submit(a, 2, []doc.Op{del})
	b.Submit(c, 1, []doc.Op{edit})
	until(t, c, "commit")
	until(t, c, "commit")
	var alive bool
	b.Inspect(func(st *doc.State) { alive = st.CardAlive("x") })
	if alive {
		t.Error("card was resurrected by a late edit")
	}
	// and a brand new edit after the delete does not bring it back either
	b.Submit(c, 2, []doc.Op{mkSet("B", "x", "text", `"much later"`)})
	until(t, c, "commit")
	b.Inspect(func(st *doc.State) { alive = st.CardAlive("x") })
	if alive {
		t.Error("card was resurrected by a newer edit")
	}
}

func TestDuplicateSubmitIsAckedNotReapplied(t *testing.T) {
	b := openBoard(t, testCfg(t.TempDir()))
	a := join(t, b, "A", -1)
	txn := []doc.Op{mkCreate("A", "c1", nil)}
	b.Submit(a, 1, txn)
	until(t, a, "commit")
	b.Submit(a, 1, []doc.Op{mkCreate("A", "c1", nil)}) // resend after a "reconnect"
	if m := until(t, a, "ack"); !m.Dup || m.CS != 1 {
		t.Errorf("ack = %+v", m)
	}
	var seq uint64
	b.Inspect(func(st *doc.State) { seq = st.Seq })
	if seq != 1 {
		t.Errorf("seq = %d", seq)
	}
}

func TestStampFromTheFutureIsRefused(t *testing.T) {
	b := openBoard(t, testCfg(t.TempDir()))
	a := join(t, b, "A", -1)
	op := mkCreate("A", "c1", nil)
	op.Stamp.Wall = time.Now().Add(time.Hour).UnixMilli()
	b.Submit(a, 1, []doc.Op{op})
	if m := until(t, a, "reject"); !strings.Contains(m.Reason, "future") {
		t.Errorf("reason = %q", m.Reason)
	}
}

func TestResyncDeltaAndSnapshot(t *testing.T) {
	cfg := testCfg(t.TempDir())
	cfg.SnapshotEvery = 1000
	cfg.HistoryMax = 5
	b := openBoard(t, cfg)
	a := join(t, b, "A", -1)
	for i := 1; i <= 30; i++ {
		b.Submit(a, uint64(i), []doc.Op{mkCreate("A", fmt.Sprintf("c%d", i), nil)})
	}
	for i := 0; i < 30; i++ {
		until(t, a, "commit")
	}
	// recent: delta
	d := join2(t, b, "D", 28)
	if d.Mode != "delta" || len(d.Commits) != 2 || d.Commits[0].Seq != 29 {
		t.Errorf("recent resync = %+v", d)
	}
	// up to date: empty delta
	if m := join2(t, b, "E", 30); m.Mode != "delta" || len(m.Commits) != 0 {
		t.Errorf("up to date = %+v", m)
	}
	// too old (history keeps ~5..10): snapshot
	s := join2(t, b, "F", 3)
	if s.Mode != "snapshot" || s.State == nil || s.State.Seq != 30 || len(s.State.Cards) != 30 {
		t.Errorf("old resync = mode %s", s.Mode)
	}
	// ahead of the board (board lost data): snapshot
	if m := join2(t, b, "G", 99); m.Mode != "snapshot" {
		t.Errorf("ahead = %s", m.Mode)
	}
	// nothing: snapshot
	if m := join2(t, b, "H", -1); m.Mode != "snapshot" {
		t.Errorf("fresh = %s", m.Mode)
	}
}

func join2(t *testing.T, b *Board, id string, since int64) msg {
	t.Helper()
	c := NewClient(id, id, 64)
	b.Join(c, since)
	return until(t, c, "sync")
}

func TestRestartRecoversSameState(t *testing.T) {
	cfg := testCfg(t.TempDir())
	cfg.SnapshotEvery = 7 // snapshots happen along the way
	b, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	a := join(t, b, "A", -1)
	for i := 1; i <= 25; i++ {
		ops := []doc.Op{mkCreate("A", fmt.Sprintf("c%d", i), map[string]string{"text": `"x"`})}
		if i%4 == 0 {
			ops = append(ops, mkSet("A", fmt.Sprintf("c%d", i-1), "pos", `{"x":1,"y":2}`))
		}
		b.Submit(a, uint64(i), ops)
	}
	for i := 0; i < 25; i++ {
		until(t, a, "commit")
	}
	want := stateJSON(b)
	b.Close()

	b2 := openBoard(t, cfg)
	if got := stateJSON(b2); got != want {
		t.Errorf("state after restart differs\n got %.200s\nwant %.200s", got, want)
	}
	// a client that had seen seq 20 can still get a delta from the recovered tail,
	// or a snapshot - either way it ends at 25
	m := join2(t, b2, "A", 20)
	if m.Seq != 25 {
		t.Errorf("seq = %d", m.Seq)
	}
}

func TestPresenceAndCursorsAreNotStored(t *testing.T) {
	cfg := testCfg(t.TempDir())
	b := openBoard(t, cfg)
	a, c := join(t, b, "A", -1), join(t, b, "B", -1)
	until(t, a, "presence")
	x, y := 1.5, 2.5
	b.Cursor(a, &x, &y)
	if m := until(t, c, "cursor"); m.ID != "A" || m.X == nil || *m.X != 1.5 {
		t.Errorf("cursor = %+v", m)
	}
	var seq uint64
	b.Inspect(func(st *doc.State) { seq = st.Seq })
	if seq != 0 {
		t.Error("cursor consumed a seq")
	}
	b.Close()
	b2 := openBoard(t, cfg)
	if len(b2.RecoveredLog.Tail) != 0 {
		t.Error("cursor reached the log")
	}
}

func TestSlowClientIsCutOffNotWaitedFor(t *testing.T) {
	b := openBoard(t, testCfg(t.TempDir()))
	slow := NewClient("slow", "slow", 2) // tiny buffer, nobody reads
	b.Join(slow, -1)
	fast := join(t, b, "fast", -1)
	for i := 1; i <= 10; i++ {
		b.Submit(fast, uint64(i), []doc.Op{mkCreate("fast", fmt.Sprintf("c%d", i), nil)})
	}
	for i := 0; i < 10; i++ {
		until(t, fast, "commit") // the fast client is never held back
	}
	closed := false
	for i := 0; i < 20 && !closed; i++ {
		select {
		case _, ok := <-slow.Send:
			closed = !ok
		default:
		}
	}
	if !closed {
		t.Error("slow client was not cut off")
	}
}
