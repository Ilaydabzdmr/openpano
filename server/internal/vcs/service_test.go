package vcs

import (
	"encoding/json"
	"io"
	"log/slog"
	"reflect"
	"testing"
	"time"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/doc"
)

var wall = time.Now().UnixMilli()

type user struct {
	t  *testing.T
	bd *board.Board
	c  *board.Client
	cs uint64
}

func newHub(t *testing.T) (*board.Hub, *Service) {
	t.Helper()
	hub := board.NewHub(board.Config{Dir: t.TempDir(), NoSync: true, Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	t.Cleanup(hub.Close)
	return hub, NewService(hub, true)
}

func join(t *testing.T, bd *board.Board, id string) *user {
	c := board.NewClient(id, id, 4096)
	bd.Join(c, -1)
	return &user{t: t, bd: bd, c: c}
}

// do submits one transaction and waits until it is committed.
func (u *user) do(ops ...doc.Op) {
	u.t.Helper()
	u.cs++
	for i := range ops {
		wall++
		ops[i].Stamp = doc.Stamp{Wall: wall, Client: u.c.ID}
	}
	u.bd.Submit(u.c, u.cs, ops)
	for {
		select {
		case b := <-u.c.Send:
			var m struct {
				T      string `json:"t"`
				Reason string `json:"reason"`
				Commit struct {
					CS uint64 `json:"cs"`
				} `json:"commit"`
			}
			_ = json.Unmarshal(b, &m)
			if m.T == "reject" {
				u.t.Fatalf("rejected: %s", m.Reason)
			}
			if m.T == "commit" && m.Commit.CS == u.cs {
				return
			}
		case <-time.After(3 * time.Second):
			u.t.Fatal("timeout waiting for commit")
		}
	}
}

// commitsSeen drains the client queue and returns the commits it received.
func (u *user) commitsSeen() []doc.Commit {
	var out []doc.Commit
	for {
		select {
		case b := <-u.c.Send:
			var m struct {
				T      string     `json:"t"`
				Commit doc.Commit `json:"commit"`
			}
			_ = json.Unmarshal(b, &m)
			if m.T == "commit" {
				out = append(out, m.Commit)
			}
		default:
			return out
		}
	}
}

func note(id, text string) doc.Op {
	return doc.Op{Type: doc.OpCardCreate, ID: id, Kind: "note", Fields: map[string]json.RawMessage{"text": json.RawMessage(`"` + text + `"`)}}
}

func setText(id, text string) doc.Op {
	return doc.Op{Type: doc.OpCardSet, ID: id, Fields: map[string]json.RawMessage{"text": json.RawMessage(`"` + text + `"`)}}
}

func visible(t *testing.T, bd *board.Board) (cards, edges []string, texts map[string]string) {
	t.Helper()
	texts = map[string]string{}
	bd.Inspect(func(st *doc.State) {
		cards, edges = st.VisibleIDs()
		for _, id := range cards {
			texts[id] = string(st.Cards[id].Fields["text"].Value)
		}
	})
	return
}

func TestCommitDiffRevertAndRevertIsACommit(t *testing.T) {
	hub, svc := newHub(t)
	bd, _ := hub.Get("p")
	a := join(t, bd, "A")
	b := join(t, bd, "B")

	a.do(note("c1", "bir"), note("c2", "iki"))
	a.do(doc.Op{Type: doc.OpEdgeCreate, ID: "e1", From: "c1", To: "c2"})
	v1, err := svc.Commit("p", "main", "Ayla", "ilk hal", "")
	if err != nil {
		t.Fatal(err)
	}

	a.do(setText("c1", "bir degisti"), note("c3", "uc"))
	a.do(doc.Op{Type: doc.OpCardDelete, ID: "c2"})
	v2, err := svc.Commit("p", "main", "Ayla", "ikinci", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(v2.Parents) != 1 || v2.Parents[0] != v1.Hash {
		t.Fatal("v2 should sit on v1")
	}

	// diff v1 -> live: c1 changed, c2 removed, c3 added
	ch, err := svc.Diff("p", "main", string(v1.Hash), "live")
	if err != nil || len(ch) != 4 { // c1 changed, c2 removed, c3 added, e1 removed (hidden with c2)
		t.Fatalf("diff: %v %+v", err, ch)
	}
	if same, _ := svc.Diff("p", "main", string(v2.Hash), "live"); len(same) != 0 {
		t.Fatalf("v2 vs live should be empty: %+v", same)
	}

	b.commitsSeen() // forget everything before the revert
	rv, err := svc.Revert("p", "main", string(v1.Hash), "Ayla", "")
	if err != nil {
		t.Fatal(err)
	}
	cards, edges, texts := visible(t, bd)
	if !reflect.DeepEqual(cards, []string{"c1", "c2"}) || !reflect.DeepEqual(edges, []string{"e1"}) || texts["c1"] != `"bir"` {
		t.Fatalf("after revert: %v %v %v", cards, edges, texts)
	}
	if rv.Ops == 0 || rv.Commit.Parents[0] != v2.Hash {
		t.Fatalf("revert result %+v", rv)
	}
	// history is kept: three commits, newest is the revert
	log, _ := svc.Log("p", "main", 0)
	if len(log) != 3 || log[0].Hash != rv.Commit.Hash || log[1].Hash != v2.Hash || log[2].Hash != v1.Hash {
		t.Fatalf("log %+v", log)
	}
	// the content of the revert commit equals v1 (the tree hash differs: stamps are new)
	if d, _ := svc.Diff("p", "main", string(v1.Hash), string(log[0].Hash)); len(d) != 0 {
		t.Fatalf("revert commit differs from v1: %+v", d)
	}
	// B saw it as ONE ordinary commit with a restore op in it
	seen := b.commitsSeen()
	if len(seen) != 1 || seen[0].Client != doc.ServerClient {
		t.Fatalf("B saw %d commits", len(seen))
	}
	var restores int
	for _, op := range seen[0].Ops {
		if op.Type == doc.OpCardRestore {
			restores++
		}
	}
	if restores != 1 {
		t.Fatalf("want 1 card.restore in the revert, got %d", restores)
	}
	// reverting back to v2 works too (the deleted c2 is deleted again, c3 returns)
	if _, err := svc.Revert("p", "main", string(v2.Hash), "Ayla", ""); err != nil {
		t.Fatal(err)
	}
	cards, _, texts = visible(t, bd)
	if !reflect.DeepEqual(cards, []string{"c1", "c3"}) || texts["c1"] != `"bir degisti"` {
		t.Fatalf("after second revert: %v %v", cards, texts)
	}
	repo, _ := svc.Repo("p")
	if _, err := repo.Fsck(); err != nil {
		t.Fatal(err)
	}
}

func TestCommitWithStaleExpectIsACleanError(t *testing.T) {
	hub, svc := newHub(t)
	bd, _ := hub.Get("p")
	join(t, bd, "A").do(note("c1", "x"))
	v1, _ := svc.Commit("p", "main", "A", "bir", "")
	if _, err := svc.Commit("p", "main", "A", "iki", ""); err != nil {
		t.Fatal(err)
	}
	_, err := svc.Commit("p", "main", "B", "stale", string(v1.Hash))
	if e := AsError(err); e == nil || e.Code != "ref_moved" {
		t.Fatalf("want ref_moved, got %v", err)
	}
	if log, _ := svc.Log("p", "main", 0); len(log) != 2 {
		t.Fatalf("log should still have 2 commits, has %d", len(log))
	}
	if log, err := svc.Log("p", "main", 0); err != nil || log == nil {
		t.Fatal("log")
	}
	if empty, err := svc.Log("p", "nobranch", 0); err != nil || len(empty) != 0 {
		t.Fatalf("log of a branch without commits: %v %v", empty, err)
	}
}

func TestRevertWithNothingToChangeStillRecords(t *testing.T) {
	hub, svc := newHub(t)
	bd, _ := hub.Get("p")
	join(t, bd, "A").do(note("c1", "x"))
	v1, _ := svc.Commit("p", "main", "A", "bir", "")
	rv, err := svc.Revert("p", "main", string(v1.Hash), "A", "")
	if err != nil || rv.Ops != 0 {
		t.Fatalf("%+v %v", rv, err)
	}
}
