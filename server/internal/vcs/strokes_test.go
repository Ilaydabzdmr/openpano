package vcs

import (
	"fmt"
	"testing"

	"github.com/pano-playground/server/internal/doc"
)

func strokeVal(n int) string {
	return fmt.Sprintf(`{"c":"#1E1E1E","w":3,"p":[%d,%d,%d,%d]}`, n, n, n+5, n+9)
}

func strokeIDs(bd interface{ Inspect(func(*doc.State)) }, card string) (ids []string) {
	bd.Inspect(func(s *doc.State) {
		for _, k := range s.Strokes(card) {
			ids = append(ids, k.ID)
		}
	})
	return
}

// Strokes drawn on two branches both survive the merge; revert brings back exactly the
// strokes of the old commit; a stroke deleted after the commit comes back too.
func TestStrokesDiffMergeAndRevert(t *testing.T) {
	hub, svc := newHub(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(mkCard("sketch", "sk", nil), mkCard("line", "ln", map[string]string{"x1": `0`, "y1": `0`, "x2": `50`, "y2": `20`, "bend": `0`}))
	a.do(setF("sk", "strokes.s1", strokeVal(1)))
	v1, err := svc.Commit("p", "main", "ann", "v1", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateBranch("p", "dal", "", "ann"); err != nil {
		t.Fatal(err)
	}
	b := join(t, mustBoard(t, hub, "p", "dal"), "bob")
	b.do(setF("sk", "strokes.s2", strokeVal(2)))
	if _, err := svc.Commit("p", "dal", "bob", "dal", ""); err != nil {
		t.Fatal(err)
	}
	a.do(setF("sk", "strokes.s3", strokeVal(3)), setF("ln", "x2", `80`))
	if _, err := svc.Commit("p", "main", "ann", "main", ""); err != nil {
		t.Fatal(err)
	}
	r, err := svc.Merge("p", "main", "dal", "", "ann", "")
	if err != nil || !r.Merged || len(r.Conflicts) != 0 {
		t.Fatalf("merge: %+v %v", r, err)
	}
	if got := strokeIDs(main, "sk"); len(got) != 3 {
		t.Fatalf("after merge: %v", got)
	}
	ch, err := svc.Diff("p", "main", string(v1.Hash), "")
	if err != nil {
		t.Fatal(err)
	}
	if len(ch) == 0 {
		t.Fatal("empty diff")
	}

	a.do(setF("sk", "strokes.s1", `""`)) // delete s1 after v1
	if got := strokeIDs(main, "sk"); len(got) != 2 {
		t.Fatalf("after delete: %v", got)
	}
	if _, err := svc.Revert("p", "main", string(v1.Hash), "ann", ""); err != nil {
		t.Fatal(err)
	}
	if got := strokeIDs(main, "sk"); len(got) != 1 || got[0] != "s1" {
		t.Fatalf("after revert want [s1], got %v", got)
	}
	// a stroke reverted away is unset (null) and does not count as live; the id stays unusable by clients only if live
	main.Inspect(func(s *doc.State) {
		if string(s.Cards["ln"].Fields["x2"].Value) != `50` {
			t.Errorf("line x2 after revert: %s", s.Cards["ln"].Fields["x2"].Value)
		}
	})
}
