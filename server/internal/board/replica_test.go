package board

import (
	"encoding/json"
	"testing"

	"github.com/pano-playground/server/internal/doc"
)

func newCard(client, id string) []doc.Op {
	return []doc.Op{{Type: doc.OpCardCreate, ID: id, Kind: "note", Stamp: stampFor(client),
		Fields: map[string]json.RawMessage{"text": json.RawMessage(`"hi"`)}}}
}

func TestReplicaFollowsLeaderCommits(t *testing.T) {
	leader := openBoard(t, testCfg(t.TempDir()))
	rc := testCfg(t.TempDir())
	rc.ReadOnly, rc.Leader = true, "leader:1"
	rep := openBoard(t, rc)

	w := NewClient("w1", "w", 64)
	leader.Join(w, -1)
	until(t, w, "sync")
	for i := 0; i < 3; i++ {
		leader.Submit(w, uint64(i+1), newCard("w1", string(rune('a'+i))))
		c := until(t, w, "commit")
		if err := rep.Replicate(*c.Commit); err != nil {
			t.Fatal(err)
		}
	}
	if rep.Seq() != 3 || leader.Seq() != 3 {
		t.Fatalf("seq leader %d replica %d", leader.Seq(), rep.Seq())
	}
	// a repeat is skipped, a gap is refused
	if err := rep.Replicate(doc.Commit{Seq: 2}); err != nil {
		t.Fatal(err)
	}
	if err := rep.Replicate(doc.Commit{Seq: 9}); err == nil {
		t.Fatal("gap accepted")
	}
}

func TestReplicaRefusesWrites(t *testing.T) {
	rc := testCfg(t.TempDir())
	rc.ReadOnly, rc.Leader = true, "leader:1"
	rep := openBoard(t, rc)
	c := NewClient("c1", "c", 16)
	rep.Join(c, -1)
	if m := until(t, c, "sync"); m.Mode != "snapshot" {
		t.Fatal(m.Mode)
	}
	rep.Submit(c, 1, newCard("c1", "x"))
	r := until(t, c, "reject")
	if r.CS != 1 {
		t.Fatal("cs not echoed")
	}
	if _, err := rep.Exec(func(*doc.State, doc.Stamp) ([]doc.Op, error) { return nil, nil }, nil); err == nil {
		t.Fatal("exec allowed on a replica")
	}
	if rep.Seq() != 0 {
		t.Fatal("replica changed")
	}
}

func TestReplicaResetCutsClientsAndKeepsState(t *testing.T) {
	dir := t.TempDir()
	rc := testCfg(dir)
	rc.ReadOnly = true
	rep := openBoard(t, rc)
	c := NewClient("c1", "c", 16)
	rep.Join(c, -1)
	until(t, c, "sync")

	st := doc.NewState()
	st.ApplyCommit(doc.Commit{Seq: 7, Client: "w", CS: 1, Ops: newCard("w", "k")})
	st.Seq = 7
	if err := rep.Reset(st); err != nil {
		t.Fatal(err)
	}
	for range c.Send { // drains what was queued, ends when the board closed it
	}
	rep.Close()
	again := openBoard(t, rc)
	if again.Seq() != 7 {
		t.Fatalf("seq after reopen = %d", again.Seq())
	}
}

func TestHiddenClientNotInPresence(t *testing.T) {
	b := openBoard(t, testCfg(t.TempDir()))
	v := NewClient("v1", "visible", 16)
	b.Join(v, -1)
	until(t, v, "sync")
	h := NewClient("h1", "hidden", 16)
	h.Hidden, h.SkipSync = true, true
	b.Join(h, -1)
	b.Submit(v, 1, newCard("v1", "z"))
	// the hidden client sees the commit but never a sync, and the visible one never lists it
	if m := next(t, h); m.T != "commit" {
		t.Fatalf("hidden got %s first", m.T)
	}
	for {
		m := next(t, v)
		if m.T == "presence" && string(m.Peers) != `[{"id":"v1","name":"visible"}]` {
			t.Fatalf("peers: %s", m.Peers)
		}
		if m.T == "commit" {
			break
		}
	}
}
