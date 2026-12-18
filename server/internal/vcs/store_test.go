package vcs

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pano-playground/server/internal/doc"
)

func newStore(t *testing.T) *Store {
	t.Helper()
	s, err := OpenStore(t.TempDir(), true)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestPutGetAndSameBytesAreWrittenOnce(t *testing.T) {
	s := newStore(t)
	h1, fresh, err := s.PutBlob([]byte("merhaba"))
	if err != nil || !fresh {
		t.Fatalf("first put: fresh=%v err=%v", fresh, err)
	}
	h2, fresh, err := s.PutBlob([]byte("merhaba"))
	if err != nil || fresh || h1 != h2 {
		t.Fatalf("second put should dedup: fresh=%v same=%v err=%v", fresh, h1 == h2, err)
	}
	if st := s.Stats(); st.Written != 1 || st.Deduped != 1 {
		t.Fatalf("stats %+v", st)
	}
	// the same bytes under another kind are another object
	if h3, _, _ := s.Put(KindTree, []byte("merhaba")); h3 == h1 {
		t.Fatal("kind must be part of the hash")
	}
	got, err := s.GetBlob(h1)
	if err != nil || string(got) != "merhaba" {
		t.Fatalf("get: %q %v", got, err)
	}
	all, _ := s.All()
	if len(all) != 2 {
		t.Fatalf("want 2 object files, got %d", len(all))
	}
}

func TestBinaryBlobRoundTrip(t *testing.T) {
	s := newStore(t)
	img := make([]byte, 100_000)
	for i := range img {
		img[i] = byte(i * 7)
	}
	h, _, err := s.PutBlob(img)
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.GetBlob(h)
	if err != nil || !bytes.Equal(got, img) {
		t.Fatal("binary blob changed")
	}
}

func TestDamagedObjectIsReportedAndBadHashesRefused(t *testing.T) {
	s := newStore(t)
	h, _, _ := s.PutBlob([]byte("abc"))
	p := s.path(h)
	b, _ := os.ReadFile(p)
	b[len(b)-1] ^= 1
	_ = os.WriteFile(p, b, 0o644)
	if _, err := s.GetBlob(h); err == nil || !strings.Contains(err.Error(), "damaged") {
		t.Fatalf("want damage error, got %v", err)
	}
	for _, bad := range []Hash{"", "../../etc/passwd", Hash(strings.Repeat("g", 64))} {
		if _, _, err := s.Get(bad); err == nil {
			t.Fatalf("bad hash %q accepted", bad)
		}
	}
	if _, _, err := s.Get(HashOf(KindBlob, []byte("never stored"))); err != ErrNotFound {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
}

func TestLeftoverTempFilesAreCleanedOnOpen(t *testing.T) {
	dir := t.TempDir()
	s, _ := OpenStore(dir, true)
	junk := filepath.Join(s.dir, "tmp", "obj-crashed")
	_ = os.WriteFile(junk, []byte("half"), 0o644)
	if _, err := OpenStore(dir, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(junk); err == nil {
		t.Fatal("crash leftover not removed")
	}
	if all, _ := s.All(); len(all) != 0 {
		t.Fatal("temp file must never look like an object")
	}
}

func card(id string, w int64, text string) *doc.Card {
	st := doc.Stamp{Wall: w, Client: "A"}
	return &doc.Card{ID: id, Kind: "note", Created: st, Fields: map[string]doc.Field{"text": {Value: json.RawMessage(`"` + text + `"`), Stamp: st}}}
}

func TestUnchangedCardsAreNotStoredAgain(t *testing.T) {
	s := newStore(t)
	st := doc.NewState()
	st.Cards["a"], st.Cards["b"], st.Cards["c"] = card("a", 1, "bir"), card("b", 2, "iki"), card("c", 3, "uc")

	p1, _ := Prepare(st)
	w1, d1, err := s.WriteObjects(p1)
	if err != nil || w1 != 4 || d1 != 0 { // 3 cards + 1 tree
		t.Fatalf("first: written=%d deduped=%d err=%v", w1, d1, err)
	}
	// nothing changed: nothing is written
	p2, _ := Prepare(st)
	if w, d, _ := s.WriteObjects(p2); w != 0 || d != 4 || p2.Tree != p1.Tree {
		t.Fatalf("same state: written=%d deduped=%d", w, d)
	}
	// one card changed: that blob and the tree are new, the other two cards are reused
	st.Cards["b"] = card("b", 9, "degisti")
	p3, _ := Prepare(st)
	if w, d, _ := s.WriteObjects(p3); w != 2 || d != 2 {
		t.Fatalf("one change: written=%d deduped=%d", w, d)
	}
	// the clients marks are not content
	st.Clients["x"] = doc.Mark{CS: 5}
	st.Seq = 77
	p4, _ := Prepare(st)
	if p4.Tree != p3.Tree {
		t.Fatal("client marks / seq must not change the tree hash")
	}
}

func TestLoadStateRoundTripKeepsTombstones(t *testing.T) {
	s := newStore(t)
	st := doc.NewState()
	st.Cards["a"] = card("a", 1, "x")
	del := doc.Stamp{Wall: 5, Client: "A"}
	st.Cards["gone"] = &doc.Card{ID: "gone", Kind: "note", Created: doc.Stamp{Wall: 1, Client: "A"}, Deleted: &del}
	st.Edges["e"] = &doc.Edge{ID: "e", From: "a", To: "gone", Created: del}
	p, _ := Prepare(st)
	if _, _, err := s.WriteObjects(p); err != nil {
		t.Fatal(err)
	}
	got, err := s.LoadState(p.Tree)
	if err != nil {
		t.Fatal(err)
	}
	want, _ := st.Marshal()
	have, _ := got.Marshal()
	var a, b doc.State
	_ = json.Unmarshal(want, &a)
	_ = json.Unmarshal(have, &b)
	a.Seq, a.Clients, b.Clients = 0, nil, nil
	aj, _ := json.Marshal(a)
	bj, _ := json.Marshal(b)
	if !bytes.Equal(aj, bj) {
		t.Fatalf("round trip differs:\n%s\n%s", aj, bj)
	}
	if got.Cards["gone"].Deleted == nil {
		t.Fatal("tombstone lost")
	}
}

// A version keeps the rich-text updates of a note, so a branch or checkout
// starts from the same text (docs/mimari.md, "zengin metin ve versiyonlar").
func TestVersionKeepsRichText(t *testing.T) {
	s := newStore(t)
	st := doc.NewState()
	st.Cards["n"] = &doc.Card{ID: "n", Kind: "note", Y: map[string][][]byte{"text": {[]byte("u1"), []byte("u2")}}}
	p, err := Prepare(st)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.WriteObjects(p); err != nil {
		t.Fatal(err)
	}
	got, err := s.LoadState(p.Tree)
	if err != nil {
		t.Fatal(err)
	}
	if y := got.Cards["n"].Y["text"]; len(y) != 2 || string(y[0]) != "u1" || string(y[1]) != "u2" {
		t.Fatalf("lost: %q", y)
	}
}
