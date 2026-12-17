package doc

import (
	"encoding/json"
	"reflect"
	"testing"
)

func fields(kv ...string) map[string]json.RawMessage {
	m := map[string]json.RawMessage{}
	for i := 0; i < len(kv); i += 2 {
		m[kv[i]] = raw(kv[i+1])
	}
	return m
}

func base3(t *testing.T) *State {
	s := NewState()
	s.Apply(create("c1", st(1, "A"), fields("text", `"base"`, "color", `"red"`)))
	s.Apply(create("c2", st(1, "A"), fields("text", `"other"`)))
	return s
}

func texts(c *Content) map[string]string {
	out := map[string]string{}
	for id, o := range c.Cards {
		out[id] = string(o.Fields["text"]) + "|" + string(o.Fields["color"])
	}
	return out
}

func TestMergeKeepsEditsToDifferentFields(t *testing.T) {
	b := base3(t)
	o, th := clone(t, b), clone(t, b)
	o.Apply(set("c1", st(10, "A"), "text", `"ours"`))
	th.Apply(set("c1", st(11, "B"), "color", `"blue"`))
	th.Apply(create("c9", st(12, "B"), fields("text", `"new"`)))
	got, cs := Merge3(b, o, th, StrategyNone)
	if len(cs) != 0 {
		t.Fatalf("conflicts: %+v", cs)
	}
	want := map[string]string{"c1": `"ours"|"blue"`, "c2": `"other"|`, "c9": `"new"|`}
	if !reflect.DeepEqual(texts(got), want) {
		t.Fatalf("got %v", texts(got))
	}
	// swapping sides gives the same content
	got2, cs2 := Merge3(b, th, o, StrategyNone)
	if len(cs2) != 0 || !reflect.DeepEqual(texts(got2), want) {
		t.Fatalf("not symmetric: %v %v", texts(got2), cs2)
	}
}

func TestMergeReportsSameFieldConflictsAndStrategiesDecide(t *testing.T) {
	b := base3(t)
	o, th := clone(t, b), clone(t, b)
	o.Apply(set("c1", st(10, "A"), "text", `"ours"`))
	th.Apply(set("c1", st(20, "B"), "text", `"theirs"`))

	_, cs := Merge3(b, o, th, StrategyNone)
	if len(cs) != 1 || cs[0].Field != "text" || string(cs[0].Base) != `"base"` || string(cs[0].Ours) != `"ours"` || string(cs[0].Theirs) != `"theirs"` || cs[0].Resolved != "" {
		t.Fatalf("conflicts: %+v", cs)
	}
	for strat, want := range map[string]string{StrategyOurs: `"ours"`, StrategyTheirs: `"theirs"`, StrategyLWW: `"theirs"`} {
		got, cs := Merge3(b, o, th, strat)
		if Unresolved(cs) != 0 || string(got.Cards["c1"].Fields["text"]) != want {
			t.Fatalf("%s: %s %+v", strat, got.Cards["c1"].Fields["text"], cs)
		}
	}
	// lww follows the stamps, not the side
	o.Apply(set("c1", st(30, "A"), "text", `"ours newer"`))
	if got, _ := Merge3(b, o, th, StrategyLWW); string(got.Cards["c1"].Fields["text"]) != `"ours newer"` {
		t.Fatalf("lww: %s", got.Cards["c1"].Fields["text"])
	}
}

func TestMergeDeleteVersusChange(t *testing.T) {
	b := base3(t)
	o, th := clone(t, b), clone(t, b)
	o.Apply(Op{Type: OpCardDelete, ID: "c1", Stamp: st(10, "A")})
	th.Apply(set("c1", st(20, "B"), "text", `"edited"`))
	th.Apply(Op{Type: OpCardDelete, ID: "c2", Stamp: st(21, "B")}) // untouched by ours: plain delete

	got, cs := Merge3(b, o, th, StrategyNone)
	if len(cs) != 1 || cs[0].ID != "c1" || cs[0].Field != "" || cs[0].Resolved != "" {
		t.Fatalf("conflicts: %+v", cs)
	}
	if got.Cards["c2"] != nil {
		t.Fatal("c2 deleted on one side only should be gone")
	}
	if got, _ := Merge3(b, o, th, StrategyLWW); got.Cards["c1"] == nil {
		t.Fatal("lww: the edit (w20) is newer than the delete (w10), card should stay")
	}
	o2 := clone(t, b)
	o2.Apply(Op{Type: OpCardDelete, ID: "c1", Stamp: st(50, "A")})
	if got, _ := Merge3(b, o2, th, StrategyLWW); got.Cards["c1"] != nil {
		t.Fatal("lww: the delete (w50) is newer than the edit (w20), card should go")
	}
	if got, _ := Merge3(b, o, th, StrategyOurs); got.Cards["c1"] != nil {
		t.Fatal("ours deleted it")
	}
}

func TestMergeApplyThroughReconcile(t *testing.T) {
	b := base3(t)
	o, th := clone(t, b), clone(t, b)
	o.Apply(set("c1", st(10, "A"), "text", `"ours"`))
	th.Apply(set("c1", st(11, "B"), "color", `"blue"`))
	th.Apply(Op{Type: OpCardDelete, ID: "c2", Stamp: st(12, "B")})
	merged, cs := Merge3(b, o, th, StrategyNone)
	if len(cs) != 0 {
		t.Fatal(cs)
	}
	ops := Reconcile(o, merged, NextServerStamp(o, 1))
	checked, err := NewServerValidator(o, DefaultLimits).Check(ServerClient, 0, ops)
	if err != nil {
		t.Fatal(err)
	}
	o.ApplyCommit(Commit{Seq: 1, Client: ServerClient, Ops: checked})
	if got := texts(o.Content()); !reflect.DeepEqual(got, map[string]string{"c1": `"ours"|"blue"`}) {
		t.Fatalf("after merge: %v", got)
	}
}
