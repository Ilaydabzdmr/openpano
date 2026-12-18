package doc

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

func st(w int64, client string) Stamp { return Stamp{Wall: w, Client: client} }

func raw(s string) json.RawMessage { return json.RawMessage(s) }

func create(id string, s Stamp, fields map[string]json.RawMessage) Op {
	return Op{Type: OpCardCreate, ID: id, Kind: "note", Stamp: s, Fields: fields}
}

func set(id string, s Stamp, name, val string) Op {
	return Op{Type: OpCardSet, ID: id, Stamp: s, Fields: map[string]json.RawMessage{name: raw(val)}}
}

func field(t *testing.T, s *State, id, name string) string {
	t.Helper()
	c := s.Cards[id]
	if c == nil {
		t.Fatalf("card %s missing", id)
	}
	return string(c.Fields[name].Value)
}

func TestStampOrder(t *testing.T) {
	cases := []struct {
		a, b Stamp
		less bool
	}{
		{Stamp{1, 0, "a"}, Stamp{2, 0, "a"}, true},
		{Stamp{2, 0, "a"}, Stamp{1, 9, "z"}, false},
		{Stamp{2, 1, "a"}, Stamp{2, 2, "a"}, true},
		{Stamp{2, 2, "a"}, Stamp{2, 2, "b"}, true},
		{Stamp{2, 2, "b"}, Stamp{2, 2, "a"}, false},
		{Stamp{2, 2, "a"}, Stamp{2, 2, "a"}, false},
	}
	for _, c := range cases {
		if got := c.a.Less(c.b); got != c.less {
			t.Errorf("%v < %v = %v, want %v", c.a, c.b, got, c.less)
		}
	}
}

func TestFieldLWWIsPerField(t *testing.T) {
	s := NewState()
	s.Apply(create("c1", st(1, "A"), map[string]json.RawMessage{"text": raw(`"hi"`)}))
	s.Apply(set("c1", st(10, "A"), "pos", `{"x":1,"y":2}`)) // move
	s.Apply(set("c1", st(9, "B"), "text", `"edit"`))        // older stamp but a different field
	if got := field(t, s, "c1", "pos"); got != `{"x":1,"y":2}` {
		t.Errorf("pos = %s", got)
	}
	if got := field(t, s, "c1", "text"); got != `"edit"` {
		t.Errorf("text = %s", got)
	}
	s.Apply(set("c1", st(5, "C"), "text", `"stale"`)) // older than the edit: loses
	if got := field(t, s, "c1", "text"); got != `"edit"` {
		t.Errorf("stale write won: %s", got)
	}
}

func TestDeletedCardCannotBeRevivedByEditOrCreate(t *testing.T) {
	s := NewState()
	s.Apply(create("c1", st(1, "A"), nil))
	s.Apply(Op{Type: OpCardDelete, ID: "c1", Stamp: st(5, "A")})
	s.Apply(set("c1", st(3, "B"), "text", `"old edit arriving late"`))
	s.Apply(set("c1", st(99, "B"), "text", `"newer edit"`))
	s.Apply(create("c1", st(100, "B"), nil))
	cards, _ := s.VisibleIDs()
	if len(cards) != 0 {
		t.Fatalf("card came back: %v", cards)
	}
	if len(s.Cards["c1"].Fields) != 0 {
		t.Errorf("tombstone kept fields")
	}
}

func TestApplyIsIdempotent(t *testing.T) {
	ops := []Op{create("c1", st(1, "A"), map[string]json.RawMessage{"text": raw(`"x"`)}), set("c1", st(4, "A"), "text", `"y"`), {Type: OpCardDelete, ID: "c1", Stamp: st(6, "B")}}
	once, twice := NewState(), NewState()
	for _, o := range ops {
		once.Apply(o)
		twice.Apply(o)
		twice.Apply(o)
	}
	a, _ := once.Marshal()
	b, _ := twice.Marshal()
	if string(a) != string(b) {
		t.Errorf("not idempotent:\n%s\n%s", a, b)
	}
}

// ---- shared vectors (also run by the web client tests) ----

type vector struct {
	Name       string `json:"name"`
	Setup      []Op   `json:"setup"`
	Concurrent []Op   `json:"concurrent"`
	Expect     struct {
		Cards map[string]struct {
			Kind   string                     `json:"kind"`
			Fields map[string]json.RawMessage `json:"fields"`
		} `json:"cards"`
		Edges map[string]struct {
			From   string                     `json:"from"`
			To     string                     `json:"to"`
			Fields map[string]json.RawMessage `json:"fields"`
		} `json:"edges"`
	} `json:"expect"`
}

func canon(m map[string]json.RawMessage) map[string]string {
	out := map[string]string{}
	for k, v := range m {
		var x any
		_ = json.Unmarshal(v, &x)
		b, _ := json.Marshal(x)
		out[k] = string(b)
	}
	return out
}

func viewOf(s *State) (cards map[string]map[string]string, kinds map[string]string, edges map[string]map[string]string) {
	cards, kinds, edges = map[string]map[string]string{}, map[string]string{}, map[string]map[string]string{}
	cid, eid := s.VisibleIDs()
	for _, id := range cid {
		f := map[string]json.RawMessage{}
		for k, v := range s.Cards[id].Fields {
			if string(v.Value) != "null" {
				f[k] = v.Value
			}
		}
		cards[id] = canon(f)
		kinds[id] = s.Cards[id].Kind
	}
	for _, id := range eid {
		f := map[string]json.RawMessage{}
		for k, v := range s.Edges[id].Fields {
			if string(v.Value) != "null" {
				f[k] = v.Value
			}
		}
		edges[id] = canon(f)
	}
	return
}

func permutations(n int) [][]int {
	if n == 0 {
		return [][]int{{}}
	}
	var out [][]int
	for _, p := range permutations(n - 1) {
		for i := 0; i <= len(p); i++ {
			q := append(append(append([]int{}, p[:i]...), n-1), p[i:]...)
			out = append(out, q)
		}
	}
	return out
}

func TestSharedMergeVectors(t *testing.T) {
	b, err := os.ReadFile("../../../protocol/testdata/merge-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Cases []vector `json:"cases"`
	}
	if err := json.Unmarshal(b, &file); err != nil {
		t.Fatal(err)
	}
	for _, v := range file.Cases {
		t.Run(v.Name, func(t *testing.T) {
			wantCards, wantKinds, wantEdges := map[string]map[string]string{}, map[string]string{}, map[string]map[string]string{}
			for id, c := range v.Expect.Cards {
				wantCards[id], wantKinds[id] = canon(c.Fields), c.Kind
			}
			for id, e := range v.Expect.Edges {
				wantEdges[id] = canon(e.Fields)
			}
			for _, perm := range permutations(len(v.Concurrent)) {
				s := NewState()
				for _, o := range v.Setup {
					s.Apply(o)
				}
				for _, i := range perm {
					s.Apply(v.Concurrent[i])
				}
				cards, kinds, edges := viewOf(s)
				if !reflect.DeepEqual(cards, wantCards) || !reflect.DeepEqual(kinds, wantKinds) || !reflect.DeepEqual(edges, wantEdges) {
					t.Fatalf("order %v: got cards=%v edges=%v", perm, cards, edges)
				}
			}
		})
	}
}

// ---- validation ----

func newV(s *State) *Validator {
	lim := DefaultLimits
	lim.MaxWall = 1_000_000
	return NewValidator(s, lim)
}

func TestValidatorRejectsBadTransactionsWithoutTrace(t *testing.T) {
	s := NewState()
	v := newV(s)
	good := create("c1", st(1, "A"), nil)
	edgeToNowhere := Op{Type: OpEdgeCreate, ID: "e1", From: "c1", To: "ghost", Stamp: st(2, "A")}
	if _, err := v.Check("A", 1, []Op{good, edgeToNowhere}); err == nil {
		t.Fatal("expected rejection")
	}
	// the card from the rejected transaction must not be known to the batch
	if _, err := v.Check("A", 2, []Op{set("c1", st(3, "A"), "text", `"x"`)}); err == nil {
		t.Fatal("rejected txn leaked its card into the batch")
	}
	// a clean transaction with the same card id still works
	if _, err := v.Check("A", 3, []Op{good}); err != nil {
		t.Fatal(err)
	}
}

func TestValidatorRules(t *testing.T) {
	s := NewState()
	s.ApplyCommit(Commit{Seq: 1, Client: "A", CS: 1, Ops: []Op{create("c1", st(1, "A"), nil), create("c2", st(1, "A"), nil), {Type: OpCardDelete, ID: "c2", Stamp: st(2, "A")}}})
	cases := []struct {
		name string
		ops  []Op
		want string // substring of the error, "" = ok
	}{
		{"set on live card", []Op{set("c1", st(3, "A"), "text", `"x"`)}, ""},
		{"set on unknown card", []Op{set("nope", st(3, "A"), "text", `"x"`)}, "unknown card"},
		{"set on tombstone is allowed (no-op)", []Op{set("c2", st(3, "A"), "text", `"x"`)}, ""},
		{"duplicate create", []Op{create("c1", st(3, "A"), nil)}, "already used"},
		{"create over tombstone", []Op{create("c2", st(3, "A"), nil)}, "already used"},
		{"unknown kind", []Op{{Type: OpCardCreate, ID: "k", Kind: "nope", Stamp: st(3, "A")}}, "unknown card kind"},
		{"field not allowed", []Op{set("c1", st(3, "A"), "evil", `1`)}, "not allowed"},
		{"pos wrong type", []Op{set("c1", st(3, "A"), "pos", `{"x":"a","y":1}`)}, "want {x,y}"},
		{"pos extra key", []Op{set("c1", st(3, "A"), "pos", `{"x":1,"y":1,"z":2}`)}, "want {x,y}"},
		{"text wrong type", []Op{set("c1", st(3, "A"), "text", `5`)}, "want string"},
		{"items wrong shape", []Op{set("c1", st(3, "A"), "items", `[{"id":"a"}]`)}, "want list"},
		{"items ok", []Op{set("c1", st(3, "A"), "items", `[{"id":"a","text":"t","done":false}]`)}, ""},
		{"stamp of another client", []Op{set("c1", st(3, "B"), "text", `"x"`)}, "bad stamp"},
		{"stamp from the future", []Op{set("c1", st(2_000_000, "A"), "text", `"x"`)}, "future"},
		{"bad id", []Op{create("../etc", st(3, "A"), nil)}, "bad id"},
		{"edge to deleted card", []Op{{Type: OpEdgeCreate, ID: "e", From: "c1", To: "c2", Stamp: st(3, "A")}}, "missing or deleted"},
		{"edge to self", []Op{{Type: OpEdgeCreate, ID: "e", From: "c1", To: "c1", Stamp: st(3, "A")}}, "bad edge ends"},
		{"create then delete then edge in one txn", []Op{create("n", st(3, "A"), nil), {Type: OpCardDelete, ID: "n", Stamp: st(4, "A")}, {Type: OpEdgeCreate, ID: "e", From: "c1", To: "n", Stamp: st(5, "A")}}, "missing or deleted"},
		{"card + edge in one txn", []Op{create("n", st(3, "A"), nil), {Type: OpEdgeCreate, ID: "e", From: "c1", To: "n", Stamp: st(4, "A")}}, ""},
		{"empty", nil, "empty"},
		{"unknown type", []Op{{Type: "card.explode", ID: "c1", Stamp: st(3, "A")}}, "unknown op type"},
	}
	for _, c := range cases {
		_, err := newV(s).Check("A", 0, c.ops)
		switch {
		case c.want == "" && err != nil:
			t.Errorf("%s: unexpected error %v", c.name, err)
		case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
			t.Errorf("%s: error %v, want containing %q", c.name, err, c.want)
		}
	}
}

func TestValidatorDuplicateAndBatchOverlay(t *testing.T) {
	s := NewState()
	s.ApplyCommit(Commit{Seq: 1, Client: "A", CS: 4, Ops: []Op{create("c1", st(1, "A"), nil)}})
	v := newV(s)
	if _, err := v.Check("A", 4, []Op{create("x", st(2, "A"), nil)}); err != ErrDuplicate {
		t.Errorf("old cs: %v", err)
	}
	if _, err := v.Check("A", 5, []Op{create("x", st(2, "A"), nil)}); err != nil {
		t.Fatal(err)
	}
	if _, err := v.Check("A", 5, []Op{create("y", st(3, "A"), nil)}); err != ErrDuplicate {
		t.Errorf("same cs inside batch: %v", err)
	}
	// a later txn in the batch sees the card created earlier in the batch ...
	if _, err := v.Check("B", 1, []Op{set("x", st(4, "B"), "text", `"hi"`)}); err != nil {
		t.Errorf("batch overlay: %v", err)
	}
	// ... and a delete earlier in the batch blocks an edge to it
	if _, err := v.Check("B", 2, []Op{{Type: OpCardDelete, ID: "x", Stamp: st(5, "B")}}); err != nil {
		t.Fatal(err)
	}
	if _, err := v.Check("B", 3, []Op{{Type: OpEdgeCreate, ID: "e", From: "c1", To: "x", Stamp: st(6, "B")}}); err == nil {
		t.Error("edge to a card deleted earlier in the batch was accepted")
	}
}

// ---- restore (server-only) ----

func TestRestoreIsServerOnly(t *testing.T) {
	s := NewState()
	s.Apply(create("c1", st(1, "A"), map[string]json.RawMessage{"text": raw(`"x"`)}))
	s.Apply(Op{Type: OpCardDelete, ID: "c1", Stamp: st(2, "A")})
	restore := Op{Type: OpCardRestore, ID: "c1", Stamp: Stamp{Wall: 5, Client: ServerClient}, Fields: map[string]json.RawMessage{"text": json.RawMessage(`"y"`)}}

	if _, err := newV(s).Check("A", 1, []Op{restore}); err == nil {
		t.Fatal("a client must not be able to restore")
	}
	forged := restore
	forged.Stamp.Client = "A"
	if _, err := newV(s).Check("A", 1, []Op{forged}); err == nil {
		t.Fatal("a client must not be able to restore, even with its own stamp")
	}
	// a normal op never revives it
	s.Apply(Op{Type: OpCardSet, ID: "c1", Stamp: st(9, "A"), Fields: map[string]json.RawMessage{"text": json.RawMessage(`"z"`)}})
	if s.CardAlive("c1") {
		t.Fatal("card.set revived a deleted card")
	}
	sv := NewServerValidator(s, DefaultLimits)
	ops, err := sv.Check(ServerClient, 0, []Op{restore})
	if err != nil {
		t.Fatal(err)
	}
	s.Apply(ops[0])
	if !s.CardAlive("c1") || string(s.Cards["c1"].Fields["text"].Value) != `"y"` {
		t.Fatalf("restore failed: %+v", s.Cards["c1"])
	}
	// restoring a live card is an error, not a silent no-op
	if _, err := NewServerValidator(s, DefaultLimits).Check(ServerClient, 0, []Op{restore}); err == nil {
		t.Fatal("restore of a live card should be refused")
	}
}

func TestValidatorYUpdate(t *testing.T) {
	st := NewState()
	st.Apply(Op{Type: OpCardCreate, ID: "n", Kind: "note", Stamp: Stamp{Wall: 1, Client: "a"}})
	st.Apply(Op{Type: OpCardCreate, ID: "t", Kind: "todo", Stamp: Stamp{Wall: 1, Client: "a"}})
	up := func(id, field, val string) []Op {
		return []Op{{Type: OpCardYUpdate, ID: id, Stamp: Stamp{Wall: 2, Client: "a"}, Fields: map[string]json.RawMessage{field: json.RawMessage(val)}}}
	}
	lim := DefaultLimits
	if _, err := NewValidator(st, lim).Check("a", 1, up("n", "text", `"AQID"`)); err == nil {
		t.Fatal("accepted with the flag off")
	}
	lim.YText = true
	for name, ops := range map[string][]Op{
		"todo card":   up("t", "text", `"AQID"`),
		"other field": up("n", "title", `"AQID"`),
		"empty":       up("n", "text", `""`),
		"not base64":  up("n", "text", `"!!"`),
		"not string":  up("n", "text", `5`),
		"unknown":     up("zz", "text", `"AQID"`),
	} {
		if _, err := NewValidator(st, lim).Check("a", 1, ops); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	ops, err := NewValidator(st, lim).Check("a", 1, up("n", "text", `"AQID"`))
	if err != nil {
		t.Fatal(err)
	}
	st.Apply(ops[0])
	st.Apply(ops[0]) // the same update twice is stored twice; Yjs ignores the repeat when it applies it
	if len(st.Cards["n"].Y["text"]) != 2 || !bytes.Equal(st.Cards["n"].Y["text"][0], []byte{1, 2, 3}) {
		t.Fatalf("stored %v", st.Cards["n"].Y)
	}
	// the revert/diff view ignores rich text
	if _, ok := st.Content().Cards["n"].Fields["text"]; ok {
		t.Fatal("content shows rich text")
	}
}

func TestYResetIsServerOnlyAndReplacesTheList(t *testing.T) {
	st := NewState()
	st.Apply(Op{Type: OpCardCreate, ID: "n", Kind: "note", Stamp: Stamp{Wall: 1, Client: "a"}})
	reset := func(val string) []Op {
		return []Op{{Type: OpCardYReset, ID: "n", Stamp: Stamp{Wall: 2, Client: "a"}, Fields: map[string]json.RawMessage{"text": json.RawMessage(val)}}}
	}
	lim := DefaultLimits
	lim.YText = true
	if _, err := NewValidator(st, lim).Check("a", 1, reset(`["AQID"]`)); err == nil {
		t.Fatal("a client sent card.yreset")
	}
	sv := NewServerValidator(st, lim)
	if _, err := sv.Check("a", 1, reset(`"AQID"`)); err == nil {
		t.Fatal("accepted a non-list")
	}
	ops, err := NewServerValidator(st, lim).Check("a", 1, reset(`["AQID","BAUG"]`))
	if err != nil {
		t.Fatal(err)
	}
	st.Apply(ops[0])
	if len(st.Cards["n"].Y["text"]) != 2 {
		t.Fatalf("set: %v", st.Cards["n"].Y)
	}
	ops, _ = NewServerValidator(st, lim).Check("a", 1, reset(`[]`))
	st.Apply(ops[0])
	if len(st.Cards["n"].Y["text"]) != 0 {
		t.Fatalf("cleared: %v", st.Cards["n"].Y)
	}
}
