package board

import (
	"testing"
	"time"
)

func recv(t *testing.T, ch <-chan VersionEvent) VersionEvent {
	t.Helper()
	select {
	case e := <-ch:
		return e
	case <-time.After(time.Second):
		t.Fatal("no event")
		return VersionEvent{}
	}
}

func TestVersionEventsReachOnlyWatchersOfThatBoard(t *testing.T) {
	var w Watchers
	a1, c1 := w.Watch("a")
	a2, c2 := w.Watch("a")
	b1, c3 := w.Watch("b")
	defer c3()
	w.Publish(VersionEvent{Board: "a", Kind: EvCommit, Head: "h1"})
	if recv(t, a1).Head != "h1" || recv(t, a2).Head != "h1" {
		t.Fatal("both watchers of a should hear it")
	}
	select {
	case e := <-b1:
		t.Fatalf("board b heard %v", e)
	default:
	}
	c1()
	w.Publish(VersionEvent{Board: "a", Kind: EvMerge, Head: "h2"})
	if recv(t, a2).Kind != EvMerge {
		t.Fatal("remaining watcher")
	}
	select {
	case e := <-a1:
		t.Fatalf("cancelled watcher heard %v", e)
	default:
	}
	c2()
}

func TestSlowWatcherNeverBlocksAndGetsAResync(t *testing.T) {
	var w Watchers
	ch, cancel := w.Watch("a")
	defer cancel()
	done := make(chan struct{})
	go func() {
		for i := 0; i < watchBuffer*3; i++ { // nobody reads: must not block
			w.Publish(VersionEvent{Board: "a", Kind: EvCommit})
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Publish blocked on a slow watcher")
	}
	for i := 0; i < watchBuffer; i++ {
		<-ch
	}
	// there is room again: the next event is preceded by a resync
	w.Publish(VersionEvent{Board: "a", Kind: EvCommit, Head: "late"})
	if e := recv(t, ch); e.Kind != EvResync {
		t.Fatalf("want resync first, got %v", e)
	}
	if e := recv(t, ch); e.Head != "late" {
		t.Fatalf("then the new event: %v", e)
	}
}
