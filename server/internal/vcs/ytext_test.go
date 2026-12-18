package vcs

import (
	"encoding/json"
	"io"
	"log/slog"
	"reflect"
	"testing"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/doc"
)

func newHubY(t *testing.T) (*board.Hub, *Service) {
	t.Helper()
	hub := board.NewHub(board.Config{Dir: t.TempDir(), NoSync: true, YText: true, Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	t.Cleanup(hub.Close)
	return hub, NewService(hub, true)
}

func yup(id, u string) doc.Op {
	raw, _ := json.Marshal([]byte(u))
	return doc.Op{Type: doc.OpCardYUpdate, ID: id, Fields: map[string]json.RawMessage{"text": raw}}
}

func yList(t *testing.T, bd *board.Board, id string) []string {
	t.Helper()
	var out []string
	bd.Inspect(func(st *doc.State) {
		for _, u := range st.Cards[id].Y["text"] {
			out = append(out, string(u))
		}
	})
	return out
}

func TestRevertRestoresRichText(t *testing.T) {
	hub, svc := newHubY(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(note("n", "x"), yup("n", "u1"))
	v1, err := svc.Commit("p", "main", "ann", "v1", "")
	if err != nil {
		t.Fatal(err)
	}
	a.do(yup("n", "u2"), yup("n", "u3"))
	if got := yList(t, main, "n"); !reflect.DeepEqual(got, []string{"u1", "u2", "u3"}) {
		t.Fatalf("before: %v", got)
	}
	r, err := svc.Revert("p", "main", string(v1.Hash), "ann", "")
	if err != nil || r.Ops == 0 {
		t.Fatalf("revert: %+v %v", r, err)
	}
	if got := yList(t, main, "n"); !reflect.DeepEqual(got, []string{"u1"}) {
		t.Fatalf("after revert: %v", got)
	}
	// the reverted text is part of the new commit too
	if _, err := svc.Revert("p", "main", string(v1.Hash), "ann", ""); err != nil {
		t.Fatal(err)
	}
	// reverting to a version without any text clears it; a deleted card comes back with its text
	a.do(doc.Op{Type: doc.OpCardDelete, ID: "n"})
	if _, err := svc.Revert("p", "main", string(v1.Hash), "ann", ""); err != nil {
		t.Fatal(err)
	}
	if got := yList(t, main, "n"); !reflect.DeepEqual(got, []string{"u1"}) {
		t.Fatalf("after restore: %v", got)
	}
}

func TestMergeUnionsRichTextOfBothBranches(t *testing.T) {
	hub, svc := newHubY(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(note("n", "x"), yup("n", "base"))
	if _, err := svc.Commit("p", "main", "ann", "v1", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateBranch("p", "dal", "", "ann"); err != nil {
		t.Fatal(err)
	}
	br := mustBoard(t, hub, "p", "dal")
	b := join(t, br, "bob")
	b.do(yup("n", "bob1"), note("m", "bob note"), yup("m", "m1"))
	if _, err := svc.Commit("p", "dal", "bob", "dal", ""); err != nil {
		t.Fatal(err)
	}
	a.do(yup("n", "ann1"))
	if _, err := svc.Commit("p", "main", "ann", "ana", ""); err != nil {
		t.Fatal(err)
	}
	r, err := svc.Merge("p", "main", "dal", "", "ann", "")
	if err != nil || !r.Merged || len(r.Conflicts) != 0 {
		t.Fatalf("merge: %+v %v", r, err)
	}
	if got := yList(t, main, "n"); !reflect.DeepEqual(got, []string{"base", "ann1", "bob1"}) {
		t.Fatalf("union: %v", got)
	}
	if got := yList(t, main, "m"); !reflect.DeepEqual(got, []string{"m1"}) {
		t.Fatalf("new card text: %v", got)
	}
	// merging again changes nothing
	if r2, err := svc.Merge("p", "main", "dal", "", "ann", ""); err != nil || !r2.UpToDate {
		t.Fatalf("again: %+v %v", r2, err)
	}
}

func TestRevertWithoutYTextFlagStillWorksOnPlainBoards(t *testing.T) {
	hub, svc := newHub(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(note("n", "one"))
	v1, _ := svc.Commit("p", "main", "ann", "v1", "")
	a.do(setText("n", "two"))
	if _, err := svc.Revert("p", "main", string(v1.Hash), "ann", ""); err != nil {
		t.Fatal(err)
	}
}

// When the plain text mirror conflicts and someone picks a side, that side's Yjs list is the result (no union).
func TestMergePickOfTextTakesThatSidesYjsList(t *testing.T) {
	hub, svc := newHubY(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(note("n", "base"), yup("n", "base"))
	svc.Commit("p", "main", "ann", "v1", "")
	svc.CreateBranch("p", "dal", "", "ann")
	b := join(t, mustBoard(t, hub, "p", "dal"), "bob")
	b.do(setText("n", "bob"), yup("n", "bob1"))
	svc.Commit("p", "dal", "bob", "dal", "")
	a.do(setText("n", "ann"), yup("n", "ann1"))
	svc.Commit("p", "main", "ann", "ana", "")

	r, err := svc.Merge("p", "main", "dal", "", "ann", "")
	if err != nil || r.Merged || len(r.Conflicts) != 1 {
		t.Fatalf("first: %+v %v", r, err)
	}
	r, err = svc.MergeWith("p", "main", "dal", MergeOptions{Author: "ann", Picks: []doc.Pick{{Kind: "card", ID: "n", Field: "text", Side: "theirs"}}})
	if err != nil || !r.Merged {
		t.Fatalf("picked: %+v %v", r, err)
	}
	if got := yList(t, main, "n"); !reflect.DeepEqual(got, []string{"base", "bob1"}) {
		t.Fatalf("theirs list: %v", got)
	}
}
