package doc

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"reflect"
	"testing"
)

// randomHistory applies n random but valid client transactions to s.
func randomHistory(t *testing.T, rng *rand.Rand, s *State, wall *int64, n int) {
	t.Helper()
	colors := []string{`"red"`, `"blue"`, `"green"`}
	cardIDs := []string{"c1", "c2", "c3", "c4"}
	for i := 0; i < n; i++ {
		*wall++
		stamp := Stamp{Wall: *wall, Client: "A"}
		var op Op
		id := cardIDs[rng.Intn(len(cardIDs))]
		switch rng.Intn(6) {
		case 0:
			op = Op{Type: OpCardCreate, ID: id, Kind: "note", Stamp: stamp, Fields: map[string]json.RawMessage{"text": raw(fmt.Sprintf(`"t%d"`, rng.Intn(5)))}}
		case 1, 2:
			f := map[string]json.RawMessage{"text": raw(fmt.Sprintf(`"t%d"`, rng.Intn(5)))}
			if rng.Intn(2) == 0 {
				f["color"] = raw(colors[rng.Intn(3)])
			}
			op = Op{Type: OpCardSet, ID: id, Stamp: stamp, Fields: f}
		case 3:
			op = Op{Type: OpCardDelete, ID: id, Stamp: stamp}
		case 4:
			a, b := cardIDs[rng.Intn(4)], cardIDs[rng.Intn(4)]
			op = Op{Type: OpEdgeCreate, ID: fmt.Sprintf("e%d", rng.Intn(4)), From: a, To: b, Stamp: stamp, Fields: map[string]json.RawMessage{"label": raw(`"l"`)}}
		case 5:
			op = Op{Type: OpEdgeDelete, ID: fmt.Sprintf("e%d", rng.Intn(4)), Stamp: stamp}
		}
		lim := DefaultLimits
		ops, err := NewValidator(s, lim).Check("A", 0, []Op{op})
		if err != nil {
			continue
		}
		s.ApplyCommit(Commit{Seq: s.Seq + 1, Ops: ops})
	}
}

func clone(t *testing.T, s *State) *State {
	t.Helper()
	b, _ := s.Marshal()
	c := NewState()
	if err := json.Unmarshal(b, c); err != nil {
		t.Fatal(err)
	}
	c.Normalize()
	return c
}

func revertTo(t *testing.T, live, target *State) []Op {
	t.Helper()
	stamp := NextServerStamp(live, 1)
	ops := Reconcile(live, target.Content(), stamp)
	if len(ops) == 0 {
		return nil
	}
	lim := DefaultLimits
	lim.MaxOps = 1 << 20
	checked, err := NewServerValidator(live, lim).Check(ServerClient, 0, ops)
	if err != nil {
		t.Fatalf("revert ops rejected: %v\n%+v", err, ops)
	}
	live.ApplyCommit(Commit{Seq: live.Seq + 1, Client: ServerClient, Ops: checked})
	return checked
}

func TestRevertGetsBackAnyEarlierContent(t *testing.T) {
	for seed := int64(1); seed <= 300; seed++ {
		rng := rand.New(rand.NewSource(seed))
		s := NewState()
		wall := int64(1000)
		randomHistory(t, rng, s, &wall, 20)
		old := clone(t, s) // "the commit"
		randomHistory(t, rng, s, &wall, 30)

		revertTo(t, s, old)
		want, got := old.Content().Visible(), s.Content().Visible()
		if !reflect.DeepEqual(want, got) {
			wj, _ := json.Marshal(want)
			gj, _ := json.Marshal(got)
			t.Fatalf("seed %d: after revert\nwant %s\ngot  %s", seed, wj, gj)
		}
		// reverting again changes nothing
		if ops := revertTo(t, s, old); len(ops) != 0 {
			t.Fatalf("seed %d: second revert produced %d ops", seed, len(ops))
		}
	}
}

func TestRevertWinsOverNewerFieldsAndBringsDeletedCardsBack(t *testing.T) {
	s := NewState()
	s.Apply(create("c1", st(1, "A"), map[string]json.RawMessage{"text": raw(`"v1"`)}))
	s.Apply(create("c2", st(1, "A"), map[string]json.RawMessage{"text": raw(`"keep"`)}))
	s.Apply(Op{Type: OpEdgeCreate, ID: "e1", From: "c1", To: "c2", Stamp: st(2, "A")})
	old := clone(t, s)

	s.Apply(set("c1", st(50, "A"), "text", `"v2"`))
	s.Apply(set("c1", st(51, "A"), "color", `"red"`))
	s.Apply(Op{Type: OpCardDelete, ID: "c2", Stamp: st(60, "A")})
	s.Apply(create("c3", st(61, "A"), map[string]json.RawMessage{"text": raw(`"new"`)}))

	ops := revertTo(t, s, old)
	if len(ops) == 0 {
		t.Fatal("expected ops")
	}
	if got := field(t, s, "c1", "text"); got != `"v1"` {
		t.Fatalf("text %s", got)
	}
	cards, edges := s.VisibleIDs()
	if !reflect.DeepEqual(cards, []string{"c1", "c2"}) || !reflect.DeepEqual(edges, []string{"e1"}) {
		t.Fatalf("visible after revert: %v %v", cards, edges)
	}
	if s.Cards["c1"].Fields["color"].Value == nil || string(s.Cards["c1"].Fields["color"].Value) != "null" {
		t.Fatalf("color should be unset, got %s", s.Cards["c1"].Fields["color"].Value)
	}
	// the revert cannot be undone by a late client op with an old stamp
	s.Apply(set("c1", st(55, "A"), "text", `"late"`))
	if got := field(t, s, "c1", "text"); got != `"v1"` {
		t.Fatalf("late op won: %s", got)
	}
	// but a later edit works again
	s.Apply(set("c1", Stamp{Wall: 1 << 40, Client: "A"}, "text", `"after"`))
	if got := field(t, s, "c1", "text"); got != `"after"` {
		t.Fatalf("edit after revert lost: %s", got)
	}
}

func TestDiffIsFieldLevel(t *testing.T) {
	a := NewState()
	a.Apply(create("c1", st(1, "A"), map[string]json.RawMessage{"text": raw(`"x"`), "color": raw(`"red"`)}))
	a.Apply(create("c2", st(1, "A"), map[string]json.RawMessage{"text": raw(`"gone"`)}))
	b := clone(t, a)
	b.Apply(set("c1", st(5, "A"), "text", `"y"`))
	b.Apply(Op{Type: OpCardDelete, ID: "c2", Stamp: st(6, "A")})
	b.Apply(create("c3", st(7, "A"), map[string]json.RawMessage{"text": raw(`"new"`)}))

	got := Diff(a, b)
	if len(got) != 3 {
		t.Fatalf("want 3 changes, got %+v", got)
	}
	if got[0].ID != "c1" || got[0].Type != "changed" || len(got[0].Fields) != 1 || got[0].Fields[0].Name != "text" ||
		string(got[0].Fields[0].Old) != `"x"` || string(got[0].Fields[0].New) != `"y"` {
		t.Fatalf("c1: %+v", got[0])
	}
	if got[1].ID != "c2" || got[1].Type != "removed" || got[2].ID != "c3" || got[2].Type != "added" {
		t.Fatalf("rest: %+v", got[1:])
	}
	if d := Diff(a, a); len(d) != 0 {
		t.Fatalf("diff with itself: %+v", d)
	}
}
