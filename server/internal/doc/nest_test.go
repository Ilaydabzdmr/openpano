package doc

import (
	"encoding/json"
	"math/rand"
	"sort"
	"testing"
)

func mkKind(kind, id string, w int64, client string) Op {
	return Op{Type: OpCardCreate, ID: id, Kind: kind, Stamp: st(w, client)}
}

func TestKeyBetween(t *testing.T) {
	// property: always strictly between, valid, and repeated insertion at any spot works
	r := rand.New(rand.NewSource(1))
	keys := []string{}
	for i := 0; i < 2000; i++ {
		at := r.Intn(len(keys) + 1)
		a, b := "", ""
		if at > 0 {
			a = keys[at-1]
		}
		if at < len(keys) {
			b = keys[at]
		}
		k, err := KeyBetween(a, b)
		if err != nil {
			t.Fatalf("KeyBetween(%q,%q): %v", a, b, err)
		}
		if !ValidKey(k) || (a != "" && k <= a) || (b != "" && k >= b) {
			t.Fatalf("KeyBetween(%q,%q) = %q", a, b, k)
		}
		keys = append(keys[:at], append([]string{k}, keys[at:]...)...)
	}
	if !sort.StringsAreSorted(keys) {
		t.Fatal("keys not sorted")
	}
	// appending forever and prepending forever stay short enough
	a := ""
	for i := 0; i < 200; i++ {
		a, _ = KeyBetween(a, "")
	}
	if len(a) > 10 {
		t.Errorf("append keys grow too fast: %d", len(a))
	}
	if _, err := KeyBetween("b", "a"); err == nil {
		t.Error("out of order must fail")
	}
	if _, err := KeyBetween("a0", ""); err == nil {
		t.Error("trailing 0 must fail")
	}
}

func nestState(t *testing.T) *State {
	s := NewState()
	v := newV(s)
	ops, err := v.Check("A", 1, []Op{mkKind("column", "col", 1, "A"), mkKind("note", "n1", 2, "A"), mkKind("note", "n2", 3, "A"), mkKind("note", "n3", 4, "A")})
	if err != nil {
		t.Fatal(err)
	}
	for _, o := range ops {
		s.Apply(o)
	}
	return s
}

func TestColumnValidation(t *testing.T) {
	s := nestState(t)
	ok := func(ops ...Op) error { _, err := newV(s).Check("A", 0, ops); return err }
	if err := ok(set("n1", st(5, "A"), "parent", `"col"`), set("n1", st(5, "A"), "order", `"V"`)); err != nil {
		t.Fatal(err)
	}
	for name, op := range map[string]Op{
		"parent is a note": set("n1", st(5, "A"), "parent", `"n2"`),
		"parent missing":   set("n1", st(5, "A"), "parent", `"nope"`),
		"self parent":      set("col", st(5, "A"), "parent", `"col"`),
		"column in column": set("col", st(5, "A"), "parent", `"col2"`),
		"bad order":        set("n1", st(5, "A"), "order", `"a0"`),
		"empty order":      set("n1", st(5, "A"), "order", `""`),
		"parent number":    set("n1", st(5, "A"), "parent", `3`),
	} {
		if ok(op) == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if err := ok(set("n1", st(5, "A"), "parent", `""`)); err != nil {
		t.Errorf("unnest: %v", err)
	}
	// create inside a column made in the same transaction; atomic reject
	if err := ok(mkKind("column", "c2", 5, "A"), Op{Type: OpCardCreate, ID: "n9", Kind: "note", Stamp: st(5, "A"), Fields: map[string]json.RawMessage{"parent": json.RawMessage(`"c2"`)}}); err != nil {
		t.Errorf("same-transaction parent: %v", err)
	}
	// deleted column cannot take children
	s.Apply(Op{Type: OpCardDelete, ID: "col", Stamp: st(9, "A")})
	if ok(set("n1", st(10, "A"), "parent", `"col"`)) == nil {
		t.Error("deleted column accepted as parent")
	}
}

// Concurrent inserts at the same spot, a move and a reorder: every arrival order gives the same list.
func TestColumnOrderConverges(t *testing.T) {
	base := nestState(t)
	apply := func(s *State, ops []Op) {
		for _, o := range ops {
			s.Apply(o)
		}
	}
	apply(base, []Op{
		set("n1", st(10, "A"), "parent", `"col"`), set("n1", st(10, "A"), "order", `"V"`),
		set("n2", st(11, "A"), "parent", `"col"`), set("n2", st(11, "A"), "order", `"k"`),
	})
	// B and C both insert n3-like cards after n1 (same key, picked independently)
	key, _ := KeyBetween("V", "k")
	concurrent := [][]Op{
		{set("n3", st(20, "B"), "parent", `"col"`), set("n3", st(20, "B"), "order", `"`+key+`"`)},
		{mkKind("note", "n4", 20, "C"), set("n4", st(21, "C"), "parent", `"col"`), set("n4", st(21, "C"), "order", `"`+key+`"`)},
		{set("n2", st(22, "A"), "order", `"`+func() string { k, _ := KeyBetween("", "V"); return k }()+`"`)}, // n2 moved to the top
		{set("n1", st(23, "D"), "parent", `""`)}, // n1 leaves
	}
	var first []string
	for trial := 0; trial < 40; trial++ {
		s := cloneForTest(t, base)
		perm := rand.New(rand.NewSource(int64(trial))).Perm(len(concurrent))
		for _, i := range perm {
			apply(s, concurrent[i])
		}
		got := s.Children("col")
		if first == nil {
			first = got
		}
		if len(got) != len(first) {
			t.Fatalf("trial %d: %v vs %v", trial, got, first)
		}
		for i := range got {
			if got[i] != first[i] {
				t.Fatalf("trial %d: %v vs %v", trial, got, first)
			}
		}
	}
	want := []string{"n2", "n3", "n4"} // n2 top, then the two tied inserts by id
	for i := range want {
		if first[i] != want[i] {
			t.Fatalf("children = %v, want %v", first, want)
		}
	}
}

func cloneForTest(t *testing.T, s *State) *State {
	b, err := s.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	c := NewState()
	if err := jsonUnmarshal(b, c); err != nil {
		t.Fatal(err)
	}
	c.Normalize()
	return c
}

// Column delete: children go back to the board (they keep their own pos); restoring brings them back.
func TestColumnDeleteReturnsChildren(t *testing.T) {
	s := nestState(t)
	s.Apply(set("n1", st(10, "A"), "pos", `{"x":5,"y":6}`))
	s.Apply(set("n1", st(11, "A"), "parent", `"col"`))
	s.Apply(set("n1", st(11, "A"), "order", `"V"`))
	if got := s.Children("col"); len(got) != 1 {
		t.Fatalf("children %v", got)
	}
	s.Apply(Op{Type: OpCardDelete, ID: "col", Stamp: st(20, "A")})
	if s.Parent("n1") != "" || len(s.Children("col")) != 0 {
		t.Fatal("child still nested in a deleted column")
	}
	if !s.CardAlive("n1") || field(t, s, "n1", "pos") != `{"x":5,"y":6}` {
		t.Fatal("child must stay alive at its own pos")
	}
	s.Apply(Op{Type: OpCardRestore, ID: "col", Stamp: st(30, ServerClient)})
	if got := s.Children("col"); len(got) != 1 || got[0] != "n1" {
		t.Fatalf("after restore: %v", got)
	}
}

func TestDocumentAndMapValidation(t *testing.T) {
	cases := []struct {
		kind string
		f    map[string]string
		ok   bool
	}{
		{"document", map[string]string{"title": `"Plan"`, "text": `"long text"`}, true},
		{"document", map[string]string{"lat": `1`}, false},
		{"map", map[string]string{"lat": `41.0`, "lng": `29`, "zoom": `12`, "label": `"Istanbul"`}, true},
		{"map", map[string]string{"lat": `91`}, false},
		{"map", map[string]string{"lng": `-181`}, false},
		{"map", map[string]string{"zoom": `20`}, false},
		{"map", map[string]string{"zoom": `3.5`}, false},
		{"map", map[string]string{"lat": `"41"`}, false},
		{"map", map[string]string{"url": `"https://tile.example/{z}"`}, false},
		{"column", map[string]string{"title": `"Todo"`, "collapsed": `true`}, true},
		{"column", map[string]string{"parent": `"x"`}, false},
		{"table", map[string]string{"title": `"T"`, "row.r1": `"V"`, "col.c1": `"V"`, "cell.r1.c1": `"hi"`}, true},
		{"table", map[string]string{"row.r1": `""`}, true}, // removed
		{"table", map[string]string{"row.r1": `"a0"`}, false},
		{"table", map[string]string{"cell.r1": `"x"`}, false},
		{"table", map[string]string{"cell.r1.c1.d": `"x"`}, false},
		{"table", map[string]string{"cell.r1.c1": `5`}, false},
		{"table", map[string]string{"cell.r.c": `"` + string(make([]byte, 0)) + `"`}, true},
		{"note", map[string]string{"cell.r.c": `"x"`}, false},
	}
	for i, c := range cases {
		_, err := newV(NewState()).Check("A", 1, []Op{mk(c.kind, "c1", c.f)})
		if (err == nil) != c.ok {
			t.Errorf("case %d %s %v: err=%v want ok=%v", i, c.kind, c.f, err, c.ok)
		}
	}
	// yupdate is accepted for documents, still refused for other kinds
	lim := DefaultLimits
	lim.YText = true
	s := NewState()
	s.Apply(mkKind("document", "d", 1, "A"))
	s.Apply(mkKind("link", "l", 1, "A"))
	y := func(id string) Op {
		return Op{Type: OpCardYUpdate, ID: id, Stamp: st(2, "A"), Fields: map[string]json.RawMessage{"text": json.RawMessage(`"AQ=="`)}}
	}
	if _, err := NewValidator(s, lim).Check("A", 0, []Op{y("d")}); err != nil {
		t.Errorf("document yupdate: %v", err)
	}
	if _, err := NewValidator(s, lim).Check("A", 0, []Op{y("l")}); err == nil {
		t.Error("link yupdate accepted")
	}
}

// Two people editing different cells of one table both keep their edit; the same cell is LWW.
func TestTableCells(t *testing.T) {
	s := NewState()
	s.Apply(mkKind("table", "t", 1, "A"))
	for i, id := range []string{"r1", "r2"} {
		k, _ := KeyBetween(map[bool]string{true: "", false: "V"}[i == 0], "")
		s.Apply(set("t", st(2, "A"), "row."+id, `"`+k+`"`))
	}
	s.Apply(set("t", st(2, "A"), "col.c1", `"V"`))
	s.Apply(set("t", st(2, "A"), "col.c2", `"k"`))
	e1 := set("t", st(10, "B"), "cell.r1.c1", `"from B"`)
	e2 := set("t", st(10, "C"), "cell.r2.c2", `"from C"`)
	e3 := set("t", st(11, "B"), "cell.r1.c2", `"old"`)
	e4 := set("t", st(12, "C"), "cell.r1.c2", `"new"`)
	for _, ops := range [][]Op{{e1, e2, e3, e4}, {e4, e3, e2, e1}} {
		x := cloneForTest(t, s)
		for _, o := range ops {
			x.Apply(o)
		}
		if x.Cell("t", "r1", "c1") != "from B" || x.Cell("t", "r2", "c2") != "from C" || x.Cell("t", "r1", "c2") != "new" {
			t.Fatalf("cells: %q %q %q", x.Cell("t", "r1", "c1"), x.Cell("t", "r2", "c2"), x.Cell("t", "r1", "c2"))
		}
		if r := x.TableAxis("t", "row"); len(r) != 2 || r[0] != "r1" {
			t.Fatalf("rows %v", r)
		}
		if c := x.TableAxis("t", "col"); len(c) != 2 || c[1] != "c2" {
			t.Fatalf("cols %v", c)
		}
	}
	s.Apply(set("t", st(20, "A"), "row.r1", `""`))
	if r := s.TableAxis("t", "row"); len(r) != 1 || r[0] != "r2" {
		t.Fatalf("after remove: %v", r)
	}
}

func jsonUnmarshal(b []byte, v any) error { return json.Unmarshal(b, v) }
