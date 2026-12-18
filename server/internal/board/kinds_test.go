package board

import (
	"encoding/json"
	"fmt"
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

func nestOps(client string) []doc.Op {
	mk := func(id, kind string, f map[string]string) doc.Op {
		fs := map[string]json.RawMessage{}
		for k, v := range f {
			fs[k] = json.RawMessage(v)
		}
		return doc.Op{Type: doc.OpCardCreate, ID: id, Kind: kind, Stamp: stampFor(client), Fields: fs}
	}
	return []doc.Op{
		mk("col", "column", map[string]string{"title": `"Todo"`}),
		mk("n1", "note", map[string]string{"parent": `"col"`, "order": `"V"`}),
		mk("tb", "table", map[string]string{"row.r1": `"V"`, "col.c1": `"V"`, "cell.r1.c1": `"hi"`}),
		mk("d", "document", map[string]string{"title": `"Plan"`, "text": `"long"`}),
		mk("m", "map", map[string]string{"lat": `41.01`, "lng": `28.97`, "zoom": `12`, "label": `"Istanbul"`}),
	}
}

// Column, table, document and map cards survive WAL replay and snapshots; nesting and cells come back intact.
func TestNestingKindsSurviveWALReplayAndSnapshot(t *testing.T) {
	for _, snapEvery := range []int{1000, 2} {
		cfg := testCfg(t.TempDir())
		cfg.SnapshotEvery = snapEvery
		b, err := Open(cfg)
		if err != nil {
			t.Fatal(err)
		}
		c := NewClient("a1", "a", 256)
		b.Join(c, -1)
		until(t, c, "sync")
		b.Submit(c, 1, nestOps("a1"))
		until(t, c, "commit")
		set := func(id, name, val string) doc.Op {
			return doc.Op{Type: doc.OpCardSet, ID: id, Stamp: stampFor("a1"), Fields: map[string]json.RawMessage{name: json.RawMessage(val)}}
		}
		b.Submit(c, 2, []doc.Op{set("tb", "cell.r1.c1", `"edited"`), set("n1", "order", `"W"`)})
		until(t, c, "commit")
		b.Submit(c, 3, []doc.Op{set("n1", "parent", `"ghost"`)}) // no such column
		until(t, c, "reject")
		b.Submit(c, 4, []doc.Op{set("m", "lat", `120`)})
		until(t, c, "reject")
		b.Close()
		again := openBoard(t, cfg)
		stateOf(again)
		var children []string
		var cell string
		again.Inspect(func(s *doc.State) { children, cell = s.Children("col"), s.Cell("tb", "r1", "c1") })
		if len(children) != 1 || children[0] != "n1" || cell != "edited" {
			t.Fatalf("snapEvery %d: children %v cell %q", snapEvery, children, cell)
		}
		got := stateOf(again).Content()
		if string(got.Cards["m"].Fields["label"]) != `"Istanbul"` || string(got.Cards["n1"].Fields["order"]) != `"W"` {
			t.Fatalf("snapEvery %d: fields: %+v", snapEvery, got.Cards)
		}
	}
}

func strokeVal(n int) string {
	return fmt.Sprintf(`{"c":"#1E1E1E","w":3,"p":[%d,%d,%d,%d]}`, n, n, n+5, n+9)
}

// Line, sketch and drawing cards: strokes written by two clients come back after a restart,
// a deleted stroke stays deleted, a changed stroke is refused.
func TestLineAndStrokesSurviveWALReplayAndSnapshot(t *testing.T) {
	for _, snapEvery := range []int{1000, 2} {
		cfg := testCfg(t.TempDir())
		cfg.SnapshotEvery = snapEvery
		b, err := Open(cfg)
		if err != nil {
			t.Fatal(err)
		}
		c1, c2 := NewClient("a1", "a", 256), NewClient("b1", "b", 256)
		b.Join(c1, -1)
		until(t, c1, "sync")
		b.Join(c2, -1)
		until(t, c2, "sync")
		mk := func(client, id, kind string, f map[string]string) doc.Op {
			fs := map[string]json.RawMessage{}
			for k, v := range f {
				fs[k] = json.RawMessage(v)
			}
			return doc.Op{Type: doc.OpCardCreate, ID: id, Kind: kind, Stamp: stampFor(client), Fields: fs}
		}
		set := func(client, id, name, val string) doc.Op {
			return doc.Op{Type: doc.OpCardSet, ID: id, Stamp: stampFor(client), Fields: map[string]json.RawMessage{name: json.RawMessage(val)}}
		}
		b.Submit(c1, 1, []doc.Op{
			mk("a1", "ln", "line", map[string]string{"x1": `10`, "y1": `10`, "x2": `100`, "y2": `60`, "bend": `5`, "endArrow": `true`}),
			mk("a1", "sk", "sketch", nil),
		})
		until(t, c1, "commit")
		b.Submit(c1, 2, []doc.Op{set("a1", "sk", "strokes.a1", strokeVal(1))})
		until(t, c1, "commit")
		b.Submit(c2, 1, []doc.Op{set("b1", "sk", "strokes.b1", strokeVal(2)), set("b1", "sk", "strokes.b2", strokeVal(3))})
		until(t, c2, "commit")
		b.Submit(c2, 2, []doc.Op{set("b1", "sk", "strokes.b2", `""`)})
		until(t, c2, "commit")
		b.Submit(c1, 3, []doc.Op{set("a1", "sk", "strokes.a1", strokeVal(7))})
		until(t, c1, "reject")
		b.Close()
		again := openBoard(t, cfg)
		stateOf(again)
		var ids []string
		var ln int
		again.Inspect(func(s *doc.State) {
			for _, k := range s.Strokes("sk") {
				ids = append(ids, k.ID)
			}
			ln = len(s.Cards["ln"].Fields)
		})
		if len(ids) != 2 || ids[0] != "a1" || ids[1] != "b1" || ln != 6 {
			t.Fatalf("snapEvery %d: strokes %v, line fields %d", snapEvery, ids, ln)
		}
	}
}
