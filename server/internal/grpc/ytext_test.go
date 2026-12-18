package grpcgate

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/pano-playground/server/internal/doc"
)

// Rich-text updates cross the gRPC snapshot unchanged and in order.
func TestSnapshotCarriesYUpdates(t *testing.T) {
	st := doc.NewState()
	st.Cards["n"] = &doc.Card{ID: "n", Kind: "note", Y: map[string][][]byte{"text": {[]byte("one"), {0, 1, 2, 255}, []byte("three")}}}
	st.Cards["m"] = &doc.Card{ID: "m", Kind: "note"}
	got := SnapshotFromPB(SnapshotToPB(st))
	if g := got.Cards["n"].Y["text"]; len(g) != 3 || !bytes.Equal(g[1], []byte{0, 1, 2, 255}) || string(g[2]) != "three" {
		t.Fatalf("lost updates: %q", g)
	}
	if got.Cards["m"].Y != nil {
		t.Fatal("empty card grew a Y map")
	}
	a, _ := json.Marshal(st)
	b, _ := json.Marshal(got)
	if !bytes.Equal(a, b) {
		t.Fatal("state differs after round trip")
	}
}
