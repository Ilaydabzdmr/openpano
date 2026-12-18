package doc

import (
	"fmt"
	"strings"
	"testing"
)

func stroke(n int) string {
	pts := make([]string, 0, 2*n)
	for i := 0; i < n; i++ {
		pts = append(pts, fmt.Sprint(i), fmt.Sprint(i*2))
	}
	return `{"c":"#1E1E1E","w":3,"p":[` + strings.Join(pts, ",") + `]}`
}

func TestStrokeValueValidation(t *testing.T) {
	cases := []struct {
		name string
		val  string
		ok   bool
	}{
		{"ok", `{"c":"#fff","w":3,"p":[0,0,1.5,2.5]}`, true},
		{"single point", `{"c":"#fff","w":3,"p":[1,1]}`, true},
		{"tombstone", `""`, true},
		{"text", `"hello"`, false},
		{"odd points", `{"c":"#fff","w":3,"p":[0,0,1]}`, false},
		{"no points", `{"c":"#fff","w":3,"p":[]}`, false},
		{"bad color", `{"c":"red","w":3,"p":[0,0]}`, false},
		{"zero width", `{"c":"#fff","w":0,"p":[0,0]}`, false},
		{"huge width", `{"c":"#fff","w":65,"p":[0,0]}`, false},
		{"far point", `{"c":"#fff","w":3,"p":[0,2000000]}`, false},
		{"extra key", `{"c":"#fff","w":3,"p":[0,0],"x":1}`, false},
		{"missing color", `{"w":3,"p":[0,0]}`, false},
		{"too many points", stroke(2001), false},
		{"max points", stroke(2000), true},
		{"string number", `{"c":"#fff","w":3,"p":["a","b"]}`, false},
	}
	for _, c := range cases {
		_, err := newV(NewState()).Check("A", 1, []Op{mk("sketch", "s", map[string]string{"strokes.a1": c.val})})
		if (err == nil) != c.ok {
			t.Errorf("%s: err=%v want ok=%v", c.name, err, c.ok)
		}
	}
	// strokes only on sketch and drawing; bad field names refused
	for _, kind := range []string{"note", "line", "image"} {
		if _, err := newV(NewState()).Check("A", 1, []Op{mk(kind, "s", map[string]string{"strokes.a1": `""`})}); err == nil {
			t.Errorf("%s must not take strokes", kind)
		}
	}
	for _, name := range []string{"strokes.", "strokes.a.b", "strokes.a b", "stroke.a"} {
		if _, err := newV(NewState()).Check("A", 1, []Op{mk("drawing", "s", map[string]string{name: `""`})}); err == nil {
			t.Errorf("field %q must be refused", name)
		}
	}
}

func TestLineValidation(t *testing.T) {
	ok := map[string]string{"x1": `10`, "y1": `10`, "x2": `200.5`, "y2": `-40`, "bend": `12`, "startArrow": `false`, "endArrow": `true`, "dashed": `true`, "weight": `2`, "label": `"on"`, "color": `"#f00"`}
	if _, err := newV(NewState()).Check("A", 1, []Op{mk("line", "l", ok)}); err != nil {
		t.Fatal(err)
	}
	for name, val := range map[string]string{"x1": `"a"`, "bend": `1e9`, "weight": `0`, "weight ": `40`, "dashed": `1`, "endArrow": `"y"`, "text": `"x"`} {
		name = strings.TrimSpace(name)
		if _, err := newV(NewState()).Check("A", 1, []Op{mk("line", "l", map[string]string{name: val})}); err == nil {
			t.Errorf("line %s=%s must be refused", name, val)
		}
	}
}

func strokeSet(id string, stamp Stamp, name, val string) Op {
	return set(id, stamp, "strokes."+name, val)
}

// Two clients draw on the same sketch at once, in any order: both strokes are kept.
func TestStrokesFromTwoClientsConverge(t *testing.T) {
	create := mk("sketch", "s", nil)
	a := strokeSet("s", st(10, "A"), "a1", stroke(3))
	b := strokeSet("s", st(10, "B"), "b1", stroke(4))
	var states []*State
	for _, order := range [][]Op{{create, a, b}, {create, b, a}} {
		s := NewState()
		for _, op := range order {
			s.Apply(op)
		}
		states = append(states, s)
	}
	m0, _ := states[0].Marshal()
	m1, _ := states[1].Marshal()
	if string(m0) != string(m1) {
		t.Fatal("states differ with op order")
	}
	got := states[0].Strokes("s")
	if len(got) != 2 || got[0].ID != "a1" || got[1].ID != "b1" || len(got[0].P) != 6 {
		t.Fatalf("strokes %+v", got)
	}
}

func TestStrokeImmutableAndTombstone(t *testing.T) {
	s := NewState()
	s.Apply(mk("sketch", "s", nil))
	v := newV(s)
	if _, err := v.Check("A", 1, []Op{strokeSet("s", st(2, "A"), "a1", stroke(2))}); err != nil {
		t.Fatal(err)
	}
	// same batch, not applied yet: still immutable
	if _, err := v.Check("A", 2, []Op{strokeSet("s", st(3, "A"), "a1", stroke(5))}); err == nil {
		t.Fatal("stroke changed inside the batch")
	}
	// the rejected transaction leaves no trace: deleting is still fine
	if _, err := v.Check("A", 3, []Op{strokeSet("s", st(4, "A"), "a1", `""`)}); err != nil {
		t.Fatal(err)
	}
	if _, err := v.Check("A", 4, []Op{strokeSet("s", st(5, "A"), "a1", stroke(2))}); err == nil {
		t.Fatal("deleted stroke came back")
	}
	// against the state
	s.Apply(strokeSet("s", st(6, "A"), "a2", stroke(2)))
	v = newV(s)
	if _, err := v.Check("A", 5, []Op{strokeSet("s", st(7, "A"), "a2", stroke(9))}); err == nil {
		t.Fatal("stroke in state was changed")
	}
	if _, err := v.Check("A", 6, []Op{strokeSet("s", st(8, "B"), "a2", `""`)}); err == nil {
		t.Fatal("client B has the wrong stamp client") // sanity: stamp client must match
	}
	if _, err := v.Check("B", 1, []Op{strokeSet("s", st(8, "B"), "a2", `""`)}); err != nil {
		t.Fatal(err)
	}
	s.Apply(strokeSet("s", st(8, "B"), "a2", `""`))
	if got := s.Strokes("s"); len(got) != 0 {
		t.Fatalf("live strokes after delete: %+v", got)
	}
	// the server's own ops (revert, merge) may restore an old value
	sv := NewServerValidator(s, DefaultLimits)
	if _, err := sv.Check(ServerClient, 0, []Op{strokeSet("s", Stamp{Wall: 9, Client: ServerClient}, "a2", stroke(2))}); err != nil {
		t.Fatal(err)
	}
}

func TestStrokeCardLimits(t *testing.T) {
	small := `{"c":"#000","w":1,"p":[0,0]}`
	s := NewState()
	s.Apply(mk("drawing", "d", nil))
	// fill to the count limit, 500 per transaction at most (MaxOps)
	v := newV(s)
	cs := uint64(0)
	for i := 0; i < maxStrokesPerCard; i += 400 {
		var ops []Op
		for j := i; j < i+400; j++ {
			ops = append(ops, strokeSet("d", st(int64(2+j), "A"), fmt.Sprint("k", j), small))
		}
		cs++
		got, err := v.Check("A", cs, ops)
		if err != nil {
			t.Fatalf("batch %d: %v", i, err)
		}
		for _, op := range got {
			s.Apply(op)
		}
	}
	v = newV(s)
	if _, err := v.Check("A", cs+1, []Op{strokeSet("d", st(99999, "A"), "extra", small)}); err == nil {
		t.Fatal("stroke count limit not enforced")
	}
	// deleting one frees nothing (the tombstone is still a field), but writing a tombstone is allowed
	if _, err := v.Check("A", cs+1, []Op{strokeSet("d", st(99999, "A"), "k1", `""`)}); err != nil {
		t.Fatal(err)
	}
	// byte limit: big strokes
	s2 := NewState()
	s2.Apply(mk("sketch", "b", nil))
	v2 := newV(s2)
	big := stroke(1800)
	var ops []Op
	for j := 0; j < 400; j++ {
		ops = append(ops, strokeSet("b", st(int64(2+j), "A"), fmt.Sprint("b", j), big))
	}
	_, err := v2.Check("A", 1, ops)
	if err == nil {
		t.Fatalf("byte limit not enforced (%d bytes written)", len(big)*400)
	}
}
