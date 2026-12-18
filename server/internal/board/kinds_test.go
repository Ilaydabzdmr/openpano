package board

import (
	"encoding/json"
	"testing"

	"github.com/pano-playground/server/internal/doc"
)

const imgHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

func kindOps(client string) []doc.Op {
	mk := func(id, kind string, f map[string]string) doc.Op {
		fs := map[string]json.RawMessage{}
		for k, v := range f {
			fs[k] = json.RawMessage(v)
		}
		return doc.Op{Type: doc.OpCardCreate, ID: id, Kind: kind, Stamp: stampFor(client), Fields: fs}
	}
	return []doc.Op{
		mk("l", "link", map[string]string{"url": `"https://example.org"`, "title": `"x"`}),
		mk("s", "swatch", map[string]string{"value": `"#ff8800"`}),
		mk("b", "boardlink", map[string]string{"board": `"other"`}),
		mk("c", "comment", map[string]string{"text": `"hi"`, "resolved": `false`}),
		mk("i", "image", map[string]string{"hash": `"` + imgHash + `"`}),
		mk("f", "file", map[string]string{"hash": `"` + imgHash + `"`, "name": `"a.pdf"`}),
	}
}

// New kinds are written to the WAL and snapshot like any card and come back after a restart.
func TestNewKindsSurviveWALReplayAndSnapshot(t *testing.T) {
	for _, snapEvery := range []int{1000, 2} { // WAL only, then snapshot + trimmed WAL
		cfg := testCfg(t.TempDir())
		cfg.SnapshotEvery = snapEvery
		b, err := Open(cfg)
		if err != nil {
			t.Fatal(err)
		}
		c := NewClient("a1", "a", 256)
		b.Join(c, -1)
		until(t, c, "sync")
		b.Submit(c, 1, kindOps("a1"))
		until(t, c, "commit")
		b.Submit(c, 2, []doc.Op{{Type: doc.OpCardSet, ID: "l", Stamp: stampFor("a1"), Fields: map[string]json.RawMessage{"description": json.RawMessage(`"d"`)}}})
		until(t, c, "commit")
		b.Submit(c, 3, []doc.Op{{Type: doc.OpCardSet, ID: "i", Stamp: stampFor("a1"), Fields: map[string]json.RawMessage{"url": json.RawMessage(`"https://x.org"`)}}})
		until(t, c, "reject")
		b.Close()
		again := openBoard(t, cfg)
		got := stateOf(again).Content()
		for id, kind := range map[string]string{"l": "link", "s": "swatch", "b": "boardlink", "c": "comment", "i": "image", "f": "file"} {
			if o := got.Cards[id]; o == nil || o.Kind != kind {
				t.Fatalf("snapEvery %d: card %s after restart: %+v", snapEvery, id, o)
			}
		}
		if string(got.Cards["l"].Fields["description"]) != `"d"` || string(got.Cards["i"].Fields["hash"]) != `"`+imgHash+`"` {
			t.Fatalf("snapEvery %d: fields lost: %+v", snapEvery, got.Cards["l"])
		}
	}
}
