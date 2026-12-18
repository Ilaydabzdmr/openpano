package board

import (
	"bytes"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/pano-playground/server/internal/doc"
)

func yop(client, id, update string) []doc.Op {
	raw, _ := json.Marshal([]byte(update)) // a JSON string holding base64
	return []doc.Op{{Type: doc.OpCardYUpdate, ID: id, Stamp: stampFor(client), Fields: map[string]json.RawMessage{"text": raw}}}
}

func ycfg(dir string) Config {
	c := testCfg(dir)
	c.YText = true
	return c
}

func yList(st *doc.State, id string) []string {
	var out []string
	for _, u := range st.Cards[id].Y["text"] {
		out = append(out, string(u))
	}
	return out
}

func sameList(a, b []string) bool {
	return bytes.Equal([]byte(fmt.Sprint(a)), []byte(fmt.Sprint(b)))
}

// Updates from two clients get one total order, the same for everyone.
func TestYUpdatesAreOrderedByTheActor(t *testing.T) {
	b := openBoard(t, ycfg(t.TempDir()))
	a, c := NewClient("a1", "a", 256), NewClient("b1", "b", 256)
	b.Join(a, -1)
	b.Join(c, -1)
	until(t, a, "sync")
	until(t, c, "sync")
	b.Submit(a, 1, newCard("a1", "n"))
	until(t, a, "commit")
	until(t, c, "commit")
	for i := 0; i < 20; i++ {
		b.Submit(a, uint64(2+i), yop("a1", "n", fmt.Sprintf("a%d", i)))
		b.Submit(c, uint64(1+i), yop("b1", "n", fmt.Sprintf("b%d", i)))
	}
	var seenA, seenC []string
	for len(seenA) < 40 {
		m := until(t, a, "commit")
		if len(m.Commit.Ops) == 1 && m.Commit.Ops[0].Type == doc.OpCardYUpdate {
			var u []byte
			_ = json.Unmarshal(m.Commit.Ops[0].Fields["text"], &u)
			seenA = append(seenA, string(u))
		}
	}
	for len(seenC) < 40 {
		m := until(t, c, "commit")
		if len(m.Commit.Ops) == 1 && m.Commit.Ops[0].Type == doc.OpCardYUpdate {
			var u []byte
			_ = json.Unmarshal(m.Commit.Ops[0].Fields["text"], &u)
			seenC = append(seenC, string(u))
		}
	}
	if !sameList(seenA, seenC) {
		t.Fatal("clients saw different orders")
	}
	if got := yList(stateOf(b), "n"); len(got) != 40 || !sameList(got, seenA) {
		t.Fatalf("state list differs from broadcast order: %d", len(got))
	}
}

func TestYUpdatesRefusedWhenOffOrOnWrongCard(t *testing.T) {
	off := openBoard(t, testCfg(t.TempDir()))
	c := NewClient("a1", "a", 64)
	off.Join(c, -1)
	until(t, c, "sync")
	off.Submit(c, 1, newCard("a1", "n"))
	until(t, c, "commit")
	off.Submit(c, 2, yop("a1", "n", "x"))
	if r := until(t, c, "reject"); r.CS != 2 {
		t.Fatal("not rejected with the flag off")
	}

	on := openBoard(t, ycfg(t.TempDir()))
	d := NewClient("a1", "a", 64)
	on.Join(d, -1)
	until(t, d, "sync")
	on.Submit(d, 1, []doc.Op{{Type: doc.OpCardCreate, ID: "t", Kind: "todo", Stamp: stampFor("a1")}})
	until(t, d, "commit")
	on.Submit(d, 2, yop("a1", "t", "x"))
	until(t, d, "reject")
	on.Submit(d, 3, yop("a1", "missing", "x"))
	until(t, d, "reject")
	on.Submit(d, 4, []doc.Op{{Type: doc.OpCardYUpdate, ID: "t", Stamp: stampFor("a1"), Fields: map[string]json.RawMessage{"text": json.RawMessage(`""`)}}})
	until(t, d, "reject")
}

func TestYUpdatesSurviveWALReplayAndSnapshot(t *testing.T) {
	for _, snapEvery := range []int{1000, 3} { // WAL only, then snapshot + trimmed WAL
		dir := t.TempDir()
		cfg := ycfg(dir)
		cfg.SnapshotEvery = snapEvery
		b, err := Open(cfg)
		if err != nil {
			t.Fatal(err)
		}
		c := NewClient("a1", "a", 256)
		b.Join(c, -1)
		until(t, c, "sync")
		b.Submit(c, 1, newCard("a1", "n"))
		for i := 0; i < 10; i++ {
			b.Submit(c, uint64(2+i), yop("a1", "n", fmt.Sprintf("u%d", i)))
		}
		for i := 0; i < 11; i++ {
			until(t, c, "commit")
		}
		want := yList(stateOf(b), "n")
		b.Close()
		again := openBoard(t, cfg)
		if got := yList(stateOf(again), "n"); len(got) != 10 || !sameList(got, want) {
			t.Fatalf("snapEvery %d: restored %v want %v", snapEvery, got, want)
		}
	}
}

// A replica that applies the leader's commits in order holds the same updates,
// and a replica started from a snapshot (Reset) does too.
func TestYUpdatesReplicaConverges(t *testing.T) {
	leader := openBoard(t, ycfg(t.TempDir()))
	rc := testCfg(t.TempDir())
	rc.ReadOnly = true
	rep := openBoard(t, rc)
	c := NewClient("a1", "a", 256)
	leader.Join(c, -1)
	until(t, c, "sync")
	leader.Submit(c, 1, newCard("a1", "n"))
	for i := 0; i < 5; i++ {
		leader.Submit(c, uint64(2+i), yop("a1", "n", fmt.Sprintf("u%d", i)))
	}
	for i := 0; i < 6; i++ {
		m := until(t, c, "commit")
		if err := rep.Replicate(*m.Commit); err != nil {
			t.Fatal(err)
		}
	}
	if !sameList(yList(stateOf(leader), "n"), yList(stateOf(rep), "n")) || len(yList(stateOf(rep), "n")) != 5 {
		t.Fatal("replica differs")
	}
	rc2 := testCfg(t.TempDir())
	rc2.ReadOnly = true
	late := openBoard(t, rc2)
	if err := late.Reset(stateOf(leader)); err != nil {
		t.Fatal(err)
	}
	if !sameList(yList(stateOf(leader), "n"), yList(stateOf(late), "n")) {
		t.Fatal("snapshot-started replica differs")
	}
}

func TestYUpdatesStayAfterDeleteAndRestore(t *testing.T) {
	st := doc.NewState()
	st.ApplyCommit(doc.Commit{Seq: 1, Client: "a", CS: 1, Ops: newCard("a", "n")})
	st.ApplyCommit(doc.Commit{Seq: 2, Client: "a", CS: 2, Ops: yop("a", "n", "u0")})
	st.ApplyCommit(doc.Commit{Seq: 3, Client: "a", CS: 3, Ops: []doc.Op{{Type: doc.OpCardDelete, ID: "n", Stamp: stampFor("a")}}})
	st.ApplyCommit(doc.Commit{Seq: 4, Client: "a", CS: 4, Ops: yop("a", "n", "late")}) // dropped: card is gone
	if got := yList(st, "n"); len(got) != 1 {
		t.Fatalf("after delete: %v", got)
	}
	st.ApplyCommit(doc.Commit{Seq: 5, Client: doc.ServerClient, Ops: []doc.Op{{Type: doc.OpCardRestore, ID: "n", Stamp: doc.Stamp{Wall: clock + 100, Client: doc.ServerClient}}}})
	if got := yList(st, "n"); len(got) != 1 || got[0] != "u0" {
		t.Fatalf("after restore: %v", got)
	}
}

// stateOf copies the board's state out of the actor (through JSON, like a snapshot).
func stateOf(b *Board) *doc.State {
	var raw []byte
	b.Inspect(func(st *doc.State) { raw, _ = st.Marshal() })
	out := doc.NewState()
	_ = json.Unmarshal(raw, out)
	out.Normalize()
	return out
}
