package vcs

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/doc"
)

func mkCard(kind, id string, f map[string]string) doc.Op {
	fs := map[string]json.RawMessage{}
	for k, v := range f {
		fs[k] = json.RawMessage(v)
	}
	return doc.Op{Type: doc.OpCardCreate, ID: id, Kind: kind, Fields: fs}
}

func setF(id, name, val string) doc.Op {
	return doc.Op{Type: doc.OpCardSet, ID: id, Fields: map[string]json.RawMessage{name: json.RawMessage(val)}}
}

func inspect(bd *board.Board, f func(*doc.State)) { bd.Inspect(f) }

// Column and table cards go through commit, branch, merge and revert like any card.
func TestColumnAndTableMergeAndRevert(t *testing.T) {
	hub, svc := newHub(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(
		mkCard("column", "col", map[string]string{"title": `"Todo"`}),
		mkCard("note", "n1", map[string]string{"text": `"one"`, "parent": `"col"`, "order": `"V"`}),
		mkCard("note", "n2", map[string]string{"text": `"two"`, "parent": `"col"`, "order": `"k"`}),
		mkCard("table", "tb", map[string]string{"row.r1": `"V"`, "row.r2": `"k"`, "col.c1": `"V"`, "col.c2": `"k"`}),
	)
	v1, err := svc.Commit("p", "main", "ann", "v1", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateBranch("p", "dal", "", "ann"); err != nil {
		t.Fatal(err)
	}
	b := join(t, mustBoard(t, hub, "p", "dal"), "bob")
	b.do(setF("tb", "cell.r1.c1", `"bob"`), mkCard("note", "n3", map[string]string{"parent": `"col"`, "order": `"c"`}))
	if _, err := svc.Commit("p", "dal", "bob", "dal", ""); err != nil {
		t.Fatal(err)
	}
	a.do(setF("tb", "cell.r2.c2", `"ann"`), setF("n2", "order", `"3"`)) // n2 moves to the top
	if _, err := svc.Commit("p", "main", "ann", "main", ""); err != nil {
		t.Fatal(err)
	}
	r, err := svc.Merge("p", "main", "dal", "", "ann", "")
	if err != nil || !r.Merged || len(r.Conflicts) != 0 {
		t.Fatalf("merge: %+v %v", r, err)
	}
	inspect(main, func(s *doc.State) {
		if got := s.Children("col"); !reflect.DeepEqual(got, []string{"n2", "n1", "n3"}) {
			t.Errorf("children %v", got)
		}
		if s.Cell("tb", "r1", "c1") != "bob" || s.Cell("tb", "r2", "c2") != "ann" {
			t.Errorf("cells %q %q", s.Cell("tb", "r1", "c1"), s.Cell("tb", "r2", "c2"))
		}
	})

	// delete the column: children go back to the board; revert to v1 brings the column and the nesting back
	a.do(doc.Op{Type: doc.OpCardDelete, ID: "col"})
	inspect(main, func(s *doc.State) {
		if s.Parent("n1") != "" || !s.CardAlive("n1") {
			t.Error("child must be back on the board and alive")
		}
	})
	if _, err := svc.Revert("p", "main", string(v1.Hash), "ann", ""); err != nil {
		t.Fatal(err)
	}
	inspect(main, func(s *doc.State) {
		if got := s.Children("col"); !reflect.DeepEqual(got, []string{"n1", "n2"}) {
			t.Errorf("after revert children %v", got)
		}
		if s.Cell("tb", "r1", "c1") != "" {
			t.Error("cell edit made after v1 should be gone after revert")
		}
	})
}
