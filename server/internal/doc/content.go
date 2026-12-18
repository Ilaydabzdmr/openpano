package doc

import (
	"bytes"
	"encoding/json"
	"sort"
)

// Obj is a card or an edge as the user sees it: no stamps, no tombstone,
// "unset" (null) fields dropped. Diff and merge compare these.
type Obj struct {
	Kind   string                     `json:"kind,omitempty"` // cards
	From   string                     `json:"from,omitempty"` // edges
	To     string                     `json:"to,omitempty"`
	Fields map[string]json.RawMessage `json:"fields"`
	// Y is the Yjs update list per rich-text field (cards only). It is not a
	// plain field: diff ignores it, revert and merge carry it (yreset).
	Y map[string][][]byte `json:"-"`
}

// Content is every live card and every not-deleted edge of a state. An edge
// whose card is deleted stays in Content (it is only hidden, and comes back
// with its card); Visible drops such edges for display.
type Content struct {
	Cards map[string]*Obj
	Edges map[string]*Obj
}

func plain(f map[string]Field) map[string]json.RawMessage {
	out := map[string]json.RawMessage{}
	for k, v := range f {
		if !isNull(v.Value) {
			out[k] = v.Value
		}
	}
	return out
}

func isNull(v json.RawMessage) bool { return len(v) == 0 || string(bytes.TrimSpace(v)) == "null" }

// Content extracts the live objects of s.
func (s *State) Content() *Content {
	c := &Content{Cards: map[string]*Obj{}, Edges: map[string]*Obj{}}
	for id, x := range s.Cards {
		if x.Deleted == nil {
			c.Cards[id] = &Obj{Kind: x.Kind, Fields: plain(x.Fields), Y: x.Y}
		}
	}
	for id, x := range s.Edges {
		if x.Deleted == nil {
			c.Edges[id] = &Obj{From: x.From, To: x.To, Fields: plain(x.Fields)}
		}
	}
	return c
}

// Visible returns a copy of c without edges that have a deleted end.
func (c *Content) Visible() *Content {
	out := &Content{Cards: c.Cards, Edges: map[string]*Obj{}}
	for id, e := range c.Edges {
		if c.Cards[e.From] != nil && c.Cards[e.To] != nil {
			out.Edges[id] = e
		}
	}
	return out
}

func sameValue(a, b json.RawMessage) bool {
	var x, y bytes.Buffer
	if json.Compact(&x, a) != nil || json.Compact(&y, b) != nil {
		return bytes.Equal(a, b)
	}
	return bytes.Equal(x.Bytes(), y.Bytes())
}

// ---- diff ----

// FieldChange is one field that differs. A nil Old means the field did not
// exist before, a nil New that it is gone.
type FieldChange struct {
	Name string          `json:"name"`
	Old  json.RawMessage `json:"old,omitempty"`
	New  json.RawMessage `json:"new,omitempty"`
}

// Change is one card or edge that differs between two states.
type Change struct {
	Kind   string        `json:"kind"` // "card" | "edge"
	ID     string        `json:"id"`
	Type   string        `json:"type"` // "added" | "removed" | "changed"
	Fields []FieldChange `json:"fields,omitempty"`
}

func diffFields(a, b map[string]json.RawMessage) []FieldChange {
	names := map[string]bool{}
	for k := range a {
		names[k] = true
	}
	for k := range b {
		names[k] = true
	}
	var out []FieldChange
	for _, k := range sortedNames(names) {
		av, aok := a[k]
		bv, bok := b[k]
		if aok && bok && sameValue(av, bv) {
			continue
		}
		fc := FieldChange{Name: k}
		if aok {
			fc.Old = av
		}
		if bok {
			fc.New = bv
		}
		out = append(out, fc)
	}
	return out
}

func sortedNames(m map[string]bool) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

func diffObjs(kind string, a, b map[string]*Obj, out *[]Change) {
	ids := map[string]bool{}
	for id := range a {
		ids[id] = true
	}
	for id := range b {
		ids[id] = true
	}
	for _, id := range sortedNames(ids) {
		x, y := a[id], b[id]
		switch {
		case x == nil:
			*out = append(*out, Change{Kind: kind, ID: id, Type: "added", Fields: diffFields(nil, y.Fields)})
		case y == nil:
			*out = append(*out, Change{Kind: kind, ID: id, Type: "removed", Fields: diffFields(x.Fields, nil)})
		default:
			if f := diffFields(x.Fields, y.Fields); len(f) > 0 {
				*out = append(*out, Change{Kind: kind, ID: id, Type: "changed", Fields: f})
			}
		}
	}
}

// Diff lists what changes when going from state a to state b, field by field.
// Cards come before edges, ids are sorted, so the result is stable.
func Diff(a, b *State) []Change {
	ca, cb := a.Content().Visible(), b.Content().Visible()
	var out []Change
	diffObjs("card", ca.Cards, cb.Cards, &out)
	diffObjs("edge", ca.Edges, cb.Edges, &out)
	return out
}

// ---- reconcile (revert, merge) ----

// NextServerStamp returns a stamp greater than every stamp in st, so the ops
// that carry it win against everything the board holds now.
func NextServerStamp(st *State, nowMs int64) Stamp {
	var max Stamp
	see := func(s *Stamp) {
		if s != nil && max.Less(*s) {
			max = *s
		}
	}
	fields := func(f map[string]Field) {
		for _, x := range f {
			see(&x.Stamp)
		}
	}
	for _, c := range st.Cards {
		see(&c.Created)
		see(c.Deleted)
		see(c.Revived)
		fields(c.Fields)
	}
	for _, e := range st.Edges {
		see(&e.Created)
		see(e.Deleted)
		see(e.Revived)
		fields(e.Fields)
	}
	if nowMs > max.Wall {
		return Stamp{Wall: nowMs, Client: ServerClient}
	}
	return Stamp{Wall: max.Wall, Counter: max.Counter + 1, Client: ServerClient}
}

// fieldOps turns "live fields" into "target fields": values that differ are
// set, values the target does not have are unset (null).
func fieldOps(live map[string]Field, target map[string]json.RawMessage) map[string]json.RawMessage {
	out := map[string]json.RawMessage{}
	for k, v := range target {
		if cur, ok := live[k]; !ok || isNull(cur.Value) || !sameValue(cur.Value, v) {
			out[k] = v
		}
	}
	for k, cur := range live {
		if _, ok := target[k]; !ok && !isNull(cur.Value) {
			out[k] = json.RawMessage("null")
		}
	}
	return out
}

// Reconcile returns ops that turn live into target's content: one stamp, ops
// ordered so that a single transaction validates (cards before the edges that
// need them, deletes last). Deleted cards in live come back through restore
// ops (same id, see docs/mimari.md); cards live has never seen are created.
// Nothing is returned when the contents already agree.
func Reconcile(live *State, target *Content, stamp Stamp) []Op {
	var cardUp, cardY, cardSet, edgeUp, edgeSet, edgeDel, cardDel []Op
	for _, id := range sortedObjIDs(target.Cards) {
		o := target.Cards[id]
		switch lc := live.Cards[id]; {
		case lc == nil:
			cardUp = append(cardUp, Op{Type: OpCardCreate, ID: id, Kind: o.Kind, Stamp: stamp, Fields: o.Fields})
		case lc.Deleted != nil:
			cardUp = append(cardUp, Op{Type: OpCardRestore, ID: id, Stamp: stamp, Fields: o.Fields})
		default:
			if f := fieldOps(lc.Fields, o.Fields); len(f) > 0 {
				cardSet = append(cardSet, Op{Type: OpCardSet, ID: id, Stamp: stamp, Fields: f})
			}
		}
	}
	for _, id := range sortedObjIDs(target.Cards) {
		var liveY map[string][][]byte
		if lc := live.Cards[id]; lc != nil {
			liveY = lc.Y
		}
		cardY = append(cardY, yResetOps(id, stamp, liveY, target.Cards[id].Y)...)
	}
	for _, id := range sortedCardIDs(live.Cards) {
		if lc := live.Cards[id]; lc.Deleted == nil && target.Cards[id] == nil {
			cardDel = append(cardDel, Op{Type: OpCardDelete, ID: id, Stamp: stamp})
		}
	}
	for _, id := range sortedObjIDs(target.Edges) {
		o := target.Edges[id]
		if target.Cards[o.From] == nil || target.Cards[o.To] == nil {
			continue // hidden in the target: nothing to bring back or create
		}
		switch le := live.Edges[id]; {
		case le == nil:
			edgeUp = append(edgeUp, Op{Type: OpEdgeCreate, ID: id, From: o.From, To: o.To, Stamp: stamp, Fields: o.Fields})
		case le.Deleted != nil:
			edgeUp = append(edgeUp, Op{Type: OpEdgeRestore, ID: id, Stamp: stamp, Fields: o.Fields})
		default:
			if f := fieldOps(le.Fields, o.Fields); len(f) > 0 {
				edgeSet = append(edgeSet, Op{Type: OpEdgeSet, ID: id, Stamp: stamp, Fields: f})
			}
		}
	}
	for _, id := range sortedEdgeIDs(live.Edges) {
		if le := live.Edges[id]; le.Deleted == nil && target.Edges[id] == nil {
			edgeDel = append(edgeDel, Op{Type: OpEdgeDelete, ID: id, Stamp: stamp})
		}
	}
	var ops []Op
	for _, part := range [][]Op{cardUp, cardY, cardSet, edgeUp, edgeSet, edgeDel, cardDel} {
		ops = append(ops, part...)
	}
	return ops
}

func sortedObjIDs(m map[string]*Obj) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}
func sortedCardIDs(m map[string]*Card) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}
func sortedEdgeIDs(m map[string]*Edge) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

// yResetOps returns one card.yreset per rich-text field whose update list
// differs between live and target (a card that was just created or restored
// has the live list of its tombstone, or none).
func yResetOps(id string, stamp Stamp, live, target map[string][][]byte) []Op {
	names := map[string]bool{}
	for k := range live {
		names[k] = true
	}
	for k := range target {
		names[k] = true
	}
	var out []Op
	for _, k := range sortedNames(names) {
		if sameUpdates(live[k], target[k]) {
			continue
		}
		l := target[k]
		if l == nil {
			l = [][]byte{}
		}
		raw, _ := json.Marshal(l)
		out = append(out, Op{Type: OpCardYReset, ID: id, Stamp: stamp, Fields: map[string]json.RawMessage{k: raw}})
	}
	return out
}

func sameUpdates(a, b [][]byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if !bytes.Equal(a[i], b[i]) {
			return false
		}
	}
	return true
}

// UnionUpdates merges two Yjs update lists: a's order first, then what only b
// has. Yjs updates commute and are idempotent, so the set is the merge.
func UnionUpdates(a, b [][]byte) [][]byte {
	seen := make(map[string]bool, len(a)+len(b))
	out := make([][]byte, 0, len(a)+len(b))
	for _, l := range [][][]byte{a, b} {
		for _, u := range l {
			if !seen[string(u)] {
				seen[string(u)] = true
				out = append(out, u)
			}
		}
	}
	return out
}
