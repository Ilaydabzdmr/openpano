package vcs

import (
	"errors"
	"sync"
	"testing"

	"github.com/pano-playground/server/internal/doc"
)

func newRepo(t *testing.T) *Repo {
	t.Helper()
	r, err := OpenRepo(t.TempDir(), true)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func stateWith(texts ...string) *doc.State {
	st := doc.NewState()
	for i, tx := range texts {
		id := string(rune('a' + i))
		st.Cards[id] = card(id, int64(i+1), tx)
	}
	return st
}

func TestCommitChainAndLog(t *testing.T) {
	r := newRepo(t)
	var hs []Hash
	for i, texts := range [][]string{{"x"}, {"x", "y"}, {"x", "yy"}} {
		p, _ := Prepare(stateWith(texts...))
		h, err := r.Commit(p, "main", "Ayla", []string{"bir", "iki", "uc"}[i], int64(100+i))
		if err != nil {
			t.Fatal(err)
		}
		hs = append(hs, h)
	}
	head, _ := r.Refs.Get("main")
	if head != hs[2] {
		t.Fatal("ref not at the last commit")
	}
	log, err := r.Log(head, 0)
	if err != nil || len(log) != 3 {
		t.Fatalf("log: %v %v", len(log), err)
	}
	if log[0].Message != "uc" || log[2].Message != "bir" || log[0].Parents[0] != hs[1] || len(log[2].Parents) != 0 {
		t.Fatalf("bad chain: %+v", log)
	}
	if lim, _ := r.Log(head, 2); len(lim) != 2 {
		t.Fatal("limit ignored")
	}
	// card "a" never changed: stored once for all three commits
	if st := r.Store.Stats(); st.Deduped == 0 {
		t.Fatalf("expected deduped blobs, got %+v", st)
	}
	if n, err := r.Fsck(); err != nil || n == 0 {
		t.Fatalf("fsck: %d %v", n, err)
	}
}

func TestRefMovesOnlyByCAS(t *testing.T) {
	r := newRepo(t)
	p1, _ := Prepare(stateWith("1"))
	h1, err := r.Commit(p1, "main", "A", "c1", 1)
	if err != nil {
		t.Fatal(err)
	}
	// creating an existing ref
	p2, _ := Prepare(stateWith("2"))
	if _, err := r.Record(p2, "main", "", nil, "B", "late", 2); !errors.Is(err, ErrRefMoved) {
		t.Fatalf("want ErrRefMoved, got %v", err)
	}
	// stale expectation
	h2, _ := r.Commit(p2, "main", "A", "c2", 2)
	p3, _ := Prepare(stateWith("3"))
	_, err = r.Record(p3, "main", h1, []Hash{h1}, "B", "stale", 3)
	var rm *RefMovedError
	if !errors.As(err, &rm) || rm.Want != h1 || rm.Got != h2 {
		t.Fatalf("want a RefMovedError{%s,%s}, got %v", h1.Short(), h2.Short(), err)
	}
	if head, _ := r.Refs.Get("main"); head != h2 {
		t.Fatal("a failed CAS moved the ref")
	}
	if _, err := r.Refs.Get("../x"); err == nil {
		t.Fatal("bad ref name accepted")
	}
}

func TestConcurrentCommitsNeverLoseOne(t *testing.T) {
	r := newRepo(t)
	var wg sync.WaitGroup
	var mu sync.Mutex
	won := 0
	for i := 0; i < 30; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			p, _ := Prepare(stateWith(string(rune('a' + i))))
			if _, err := r.Commit(p, "main", "A", "c", int64(i)); err == nil {
				mu.Lock()
				won++
				mu.Unlock()
			} else if !errors.Is(err, ErrRefMoved) {
				t.Error(err)
			}
		}(i)
	}
	wg.Wait()
	head, _ := r.Refs.Get("main")
	log, err := r.Log(head, 0)
	if err != nil || len(log) != won || won == 0 {
		t.Fatalf("history has %d commits but %d commits reported success (%v)", len(log), won, err)
	}
}
