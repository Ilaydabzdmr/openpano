package vcs

import (
	"os"
	"reflect"
	"testing"

	"github.com/pano-playground/server/internal/board"
)

func mustBoard(t *testing.T, hub *board.Hub, id, branch string) *board.Board {
	t.Helper()
	bd, err := hub.GetBranch(id, branch)
	if err != nil {
		t.Fatal(err)
	}
	return bd
}

func TestBranchIsASeparateLiveBoard(t *testing.T) {
	hub, svc := newHub(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(note("c1", "one"), note("c2", "two"))
	v1, err := svc.Commit("p", "main", "ann", "v1", "")
	if err != nil {
		t.Fatal(err)
	}
	a.do(setText("c1", "uncommitted")) // the branch starts from LIVE state

	bi, err := svc.CreateBranch("p", "deneme", "", "ann")
	if err != nil {
		t.Fatal(err)
	}
	if head, _ := rp(svc).Refs.Get("main"); head != v1.Hash {
		t.Fatal("creating a branch moved the source ref")
	}
	c, _ := rp(svc).Store.GetCommit(bi.Head)
	if len(c.Parents) != 1 || c.Parents[0] != v1.Hash {
		t.Fatalf("branch start commit parents = %v", c.Parents)
	}

	br := mustBoard(t, hub, "p", "deneme")
	_, _, texts := visible(t, br)
	if texts["c1"] != `"uncommitted"` || texts["c2"] != `"two"` {
		t.Fatalf("branch content: %v", texts)
	}
	// edits on the branch stay on the branch, and the other way round
	b := join(t, br, "bob")
	b.do(setText("c2", "branch edit"), note("c3", "only on branch"))
	a.do(setText("c1", "main edit"))
	_, _, mt := visible(t, main)
	_, _, bt := visible(t, br)
	if mt["c2"] != `"two"` || mt["c3"] != "" || bt["c1"] != `"uncommitted"` || bt["c3"] == "" {
		t.Fatalf("not isolated: main=%v branch=%v", mt, bt)
	}
	if e, err := svc.Commit("p", "deneme", "bob", "on branch", ""); err != nil || e.Commit.Parents[0] != bi.Head {
		t.Fatalf("branch commit: %v %v", e, err)
	}
	if h, _ := rp(svc).Refs.Get("main"); h != v1.Hash {
		t.Fatal("a branch commit moved main")
	}

	list, _ := svc.Branches("p")
	if len(list) != 2 || list[0].Name != "main" || list[1].Name != "deneme" {
		t.Fatalf("branches: %+v", list)
	}
}

func TestBranchFromCommitNamesAndLeftovers(t *testing.T) {
	hub, svc := newHub(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(note("c1", "one"))
	v1, _ := svc.Commit("p", "main", "ann", "v1", "")
	a.do(setText("c1", "two"), note("c2", "x"))

	bi, err := svc.CreateBranch("p", "eski", string(v1.Hash), "ann")
	if err != nil || bi.Head != v1.Hash {
		t.Fatalf("from commit: %v %v", bi, err)
	}
	_, _, texts := visible(t, mustBoard(t, hub, "p", "eski"))
	if !reflect.DeepEqual(texts, map[string]string{"c1": `"one"`}) {
		t.Fatalf("branch from commit: %v", texts)
	}

	for _, name := range []string{"main", "", "a b", "../x", "eski"} {
		if _, err := svc.CreateBranch("p", name, "", "ann"); err == nil {
			t.Fatalf("branch name %q should fail", name)
		}
	}
	if _, err := svc.CreateBranch("p", "yok", "kaynak-yok", "ann"); err == nil {
		t.Fatal("unknown source should fail")
	}
	if _, err := hub.GetBranch("p", "yok"); err == nil {
		t.Fatal("a failed create must not leave a board behind")
	}

	// crash leftover: directory without a ref is rebuilt
	if err := os.MkdirAll(board.BranchDir(hub.Dir(), "p", "yarim")+"/junk", 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateBranch("p", "yarim", "", "ann"); err != nil {
		t.Fatalf("leftover dir: %v", err)
	}
	if _, err := os.Stat(board.BranchDir(hub.Dir(), "p", "yarim") + "/junk"); err == nil {
		t.Fatal("leftover was not cleaned")
	}
}

func TestMergeCombinesFieldsAndReportsConflicts(t *testing.T) {
	hub, svc := newHub(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(note("c1", "one"), note("c2", "two"))
	if _, err := svc.Commit("p", "main", "ann", "v1", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateBranch("p", "dal", "", "ann"); err != nil {
		t.Fatal(err)
	}
	br := mustBoard(t, hub, "p", "dal")
	b := join(t, br, "bob")
	b.do(setText("c1", "bob one"), note("c3", "bob new"))
	if _, err := svc.Commit("p", "dal", "bob", "dal isi", ""); err != nil {
		t.Fatal(err)
	}
	a.do(setText("c2", "ann two"))
	oursBefore, _ := rp(svc).Refs.Get("main")
	if _, err := svc.Commit("p", "main", "ann", "ana isi", ""); err != nil {
		t.Fatal(err)
	}

	r, err := svc.Merge("p", "main", "dal", "", "ann", "")
	if err != nil || !r.Merged || len(r.Conflicts) != 0 {
		t.Fatalf("merge: %+v %v", r, err)
	}
	if len(r.Commit.Commit.Parents) != 2 {
		t.Fatalf("merge commit parents: %v", r.Commit.Commit.Parents)
	}
	_, _, texts := visible(t, main)
	want := map[string]string{"c1": `"bob one"`, "c2": `"ann two"`, "c3": `"bob new"`}
	if !reflect.DeepEqual(texts, want) {
		t.Fatalf("merged: %v", texts)
	}
	if h, _ := rp(svc).Refs.Get("main"); h != r.Commit.Hash || h == oursBefore {
		t.Fatal("main ref did not move to the merge commit")
	}
	// merging again is a no-op
	if r2, err := svc.Merge("p", "main", "dal", "", "ann", ""); err != nil || !r2.UpToDate {
		t.Fatalf("second merge: %+v %v", r2, err)
	}
	if n, err := rp(svc).Fsck(); err != nil {
		t.Fatalf("fsck after merge (%d objects): %v", n, err)
	}
}

func TestMergeConflictAppliesNothingUntilStrategy(t *testing.T) {
	hub, svc := newHub(t)
	main := mustBoard(t, hub, "p", "main")
	a := join(t, main, "ann")
	a.do(note("c1", "one"))
	svc.Commit("p", "main", "ann", "v1", "")
	svc.CreateBranch("p", "dal", "", "ann")
	b := join(t, mustBoard(t, hub, "p", "dal"), "bob")
	b.do(setText("c1", "bob"))
	svc.Commit("p", "dal", "bob", "bob", "")
	a.do(setText("c1", "ann")) // later write: lww keeps ann
	svc.Commit("p", "main", "ann", "ann", "")

	head, _ := rp(svc).Refs.Get("main")
	r, err := svc.Merge("p", "main", "dal", "", "ann", "")
	if err != nil || r.Merged || len(r.Conflicts) != 1 || r.Conflicts[0].Field != "text" {
		t.Fatalf("expected one open conflict: %+v %v", r, err)
	}
	if h, _ := rp(svc).Refs.Get("main"); h != head {
		t.Fatal("conflicting merge moved the ref")
	}
	if _, _, tx := visible(t, main); tx["c1"] != `"ann"` {
		t.Fatalf("conflicting merge changed the board: %v", tx)
	}
	r, err = svc.Merge("p", "main", "dal", "theirs", "ann", "")
	if err != nil || !r.Merged {
		t.Fatalf("theirs: %+v %v", r, err)
	}
	if _, _, tx := visible(t, main); tx["c1"] != `"bob"` {
		t.Fatalf("theirs should win: %v", tx)
	}
	if _, err := svc.Merge("p", "main", "dal", "kural", "ann", ""); err == nil {
		t.Fatal("unknown strategy should fail")
	}
}

func rp(svc *Service) *Repo {
	r, err := svc.Repo("p")
	if err != nil {
		panic(err)
	}
	return r
}
