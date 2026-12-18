package doc

import (
	"encoding/json"
	"strings"
	"testing"
)

const goodHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

func mk(kind, id string, f map[string]string) Op {
	m := map[string][]byte{}
	for k, v := range f {
		m[k] = []byte(v)
	}
	op := Op{Type: OpCardCreate, ID: id, Kind: kind, Stamp: st(1, "A")}
	op.Fields = map[string]json.RawMessage{}
	for k, v := range m {
		op.Fields[k] = raw(string(v))
	}
	return op
}

func TestKindFieldValidation(t *testing.T) {
	long := `"` + strings.Repeat("a", 2100) + `"`
	cases := []struct {
		name string
		kind string
		f    map[string]string
		ok   bool
	}{
		{"link ok", "link", map[string]string{"url": `"https://example.org/a?b=1"`, "title": `"T"`, "description": `"D"`}, true},
		{"link empty url", "link", map[string]string{"url": `""`}, true},
		{"link javascript", "link", map[string]string{"url": `"javascript:alert(1)"`}, false},
		{"link no host", "link", map[string]string{"url": `"http://"`}, false},
		{"link url too long", "link", map[string]string{"url": long}, false},
		{"link wrong field", "link", map[string]string{"hash": `"` + goodHash + `"`}, false},
		{"link preview", "link", map[string]string{"url": `"https://x.org"`, "image": `"https://x.org/a.png"`, "site": `"X"`}, true},
		{"link preview image bad", "link", map[string]string{"image": `"javascript:alert(1)"`}, false},
		{"link long site", "link", map[string]string{"site": `"` + strings.Repeat("a", 121) + `"`}, false},
		{"swatch ok", "swatch", map[string]string{"value": `"#1a73e8"`, "title": `"blue"`}, true},
		{"swatch short and alpha", "swatch", map[string]string{"value": `"#fff"`}, true},
		{"swatch bad color", "swatch", map[string]string{"value": `"blue"`}, false},
		{"swatch wrong field", "swatch", map[string]string{"url": `"https://x.org"`}, false},
		{"boardlink ok", "boardlink", map[string]string{"board": `"other-1"`}, true},
		{"boardlink bad id", "boardlink", map[string]string{"board": `"../etc"`}, false},
		{"boardlink number", "boardlink", map[string]string{"board": `5`}, false},
		{"comment ok", "comment", map[string]string{"text": `"hi"`, "author": `"Ayla"`, "resolved": `false`}, true},
		{"comment resolved string", "comment", map[string]string{"resolved": `"yes"`}, false},
		{"comment long author", "comment", map[string]string{"author": `"` + strings.Repeat("a", 65) + `"`}, false},
		{"image ok", "image", map[string]string{"hash": `"` + goodHash + `"`, "alt": `"cat"`, "name": `"cat.png"`}, true},
		{"image short hash", "image", map[string]string{"hash": `"abc"`}, false},
		{"image upper hash", "image", map[string]string{"hash": `"` + strings.ToUpper(goodHash) + `"`}, false},
		{"image items", "image", map[string]string{"items": `[]`}, false},
		{"audio ok", "audio", map[string]string{"hash": `"` + goodHash + `"`, "name": `"a.mp3"`}, true},
		{"video ok", "video", map[string]string{"hash": `"` + goodHash + `"`}, true},
		{"file ok", "file", map[string]string{"hash": `"` + goodHash + `"`, "name": `"r.pdf"`}, true},
		{"file long name", "file", map[string]string{"name": `"` + strings.Repeat("a", 300) + `"`}, false},
		{"placement common", "file", map[string]string{"pos": `{"x":1,"y":2}`, "size": `{"w":3,"h":4}`, "color": `"#fff"`}, true},
		{"unknown kind", "nope", nil, false},
		{"note keeps old fields", "note", map[string]string{"text": `"x"`, "title": `"y"`, "items": `[]`}, true},
		{"note url", "note", map[string]string{"url": `"https://x.org"`}, false},
	}
	for _, c := range cases {
		_, err := newV(NewState()).Check("A", 1, []Op{mk(c.kind, "c1", c.f)})
		if (err == nil) != c.ok {
			t.Errorf("%s: err=%v, want ok=%v", c.name, err, c.ok)
		}
	}
}

// card.set is checked against the whitelist of the card's own kind: the kind comes
// from the same transaction, an earlier one in the batch, or the state.
func TestSetUsesKindOfCard(t *testing.T) {
	s := NewState()
	s.Apply(Op{Type: OpCardCreate, ID: "L", Kind: "link", Stamp: st(1, "A")})
	v := newV(s)
	if _, err := v.Check("A", 1, []Op{set("L", st(2, "A"), "url", `"https://x.org"`)}); err != nil {
		t.Fatal(err)
	}
	if _, err := v.Check("A", 2, []Op{set("L", st(3, "A"), "hash", `"`+goodHash+`"`)}); err == nil {
		t.Fatal("link must not take a hash")
	}
	// kind created in the same transaction, and in an earlier one of the batch
	if _, err := v.Check("A", 3, []Op{mk("image", "I", nil), set("I", st(4, "A"), "hash", `"`+goodHash+`"`)}); err != nil {
		t.Fatal(err)
	}
	if _, err := v.Check("A", 4, []Op{set("I", st(5, "A"), "url", `"https://x.org"`)}); err == nil {
		t.Fatal("image must not take a url")
	}
	// a rejected transaction leaves no kind behind
	if _, err := v.Check("A", 5, []Op{mk("swatch", "S", nil), set("S", st(6, "A"), "nope", `1`)}); err == nil {
		t.Fatal("expected rejection")
	}
	if _, err := v.Check("A", 6, []Op{set("S", st(7, "A"), "value", `"#fff"`)}); err == nil {
		t.Fatal("rejected card must not exist")
	}
}

func TestNewKindsSurviveCommitReplay(t *testing.T) {
	s := NewState()
	ops := []Op{
		mk("link", "L", map[string]string{"url": `"https://x.org"`}),
		mk("image", "I", map[string]string{"hash": `"` + goodHash + `"`}),
	}
	got, err := newV(s).Check("A", 1, ops)
	if err != nil {
		t.Fatal(err)
	}
	s.ApplyCommit(Commit{Seq: 1, Client: "A", CS: 1, Ops: got})
	c := s.Content()
	if c.Cards["L"].Kind != "link" || string(c.Cards["I"].Fields["hash"]) != `"`+goodHash+`"` {
		t.Fatalf("content %+v", c.Cards)
	}
}
