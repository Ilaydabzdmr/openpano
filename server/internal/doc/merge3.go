package doc

import (
	"encoding/json"
	"sort"
)

// Merge strategies for conflicts. With StrategyNone conflicts are only reported.
const (
	StrategyNone   = ""
	StrategyOurs   = "ours"
	StrategyTheirs = "theirs"
	StrategyLWW    = "lww" // the side whose write has the larger stamp wins
)

// Conflict is something both sides changed in different ways since the
// common ancestor. Field is empty when one side deleted the object and the
// other changed it.
type Conflict struct {
	Kind     string          `json:"kind"` // card | edge
	ID       string          `json:"id"`
	Field    string          `json:"field,omitempty"`
	Base     json.RawMessage `json:"base,omitempty"`
	Ours     json.RawMessage `json:"ours,omitempty"`
	Theirs   json.RawMessage `json:"theirs,omitempty"`
	Resolved string          `json:"resolved,omitempty"` // "ours" | "theirs" when a strategy decided
}

// Pick is the user's answer for one conflict: take "ours" or "theirs". Field is
// empty for a delete-versus-change conflict.
type Pick struct {
	Kind  string `json:"kind"`
	ID    string `json:"id"`
	Field string `json:"field,omitempty"`
	Side  string `json:"side"` // "ours" | "theirs"
}

type pickKey struct{ kind, id, field string }

// Merge3 is a field level three-way merge. base is the common ancestor, ours
// the board we merge into, theirs the other side. It returns the content the
// merged board should have and the conflicts found (resolved or not).
// Fields changed on one side only are taken from that side, so "A moved the
// card, B edited the text" keeps both. The result is the same whichever side
// is called ours, as long as no conflict was decided by a strategy.
func Merge3(base, ours, theirs *State, strategy string) (*Content, []Conflict) {
	return Merge3Picks(base, ours, theirs, strategy, nil)
}

// Merge3Picks is Merge3 where the user already decided some conflicts. A pick
// wins over the strategy; a conflict with neither stays unresolved.
func Merge3Picks(base, ours, theirs *State, strategy string, picks []Pick) (*Content, []Conflict) {
	pm := map[pickKey]string{}
	for _, p := range picks {
		if p.Side == "ours" || p.Side == "theirs" {
			pm[pickKey{p.Kind, p.ID, p.Field}] = p.Side
		}
	}
	bc, oc, tc := base.Content(), ours.Content(), theirs.Content()
	out := &Content{Cards: map[string]*Obj{}, Edges: map[string]*Obj{}}
	var conflicts []Conflict
	mergeKind := func(kind string, b, o, t map[string]*Obj, into map[string]*Obj) {
		ids := map[string]bool{}
		for _, m := range []map[string]*Obj{b, o, t} {
			for id := range m {
				ids[id] = true
			}
		}
		for _, id := range sortedNames(ids) {
			x, cs := mergeOne(kind, id, b[id], o[id], t[id], ours, theirs, strategy, pm)
			conflicts = append(conflicts, cs...)
			if x != nil {
				into[id] = x
			}
		}
	}
	mergeKind("card", bc.Cards, oc.Cards, tc.Cards, out.Cards)
	mergeKind("edge", bc.Edges, oc.Edges, tc.Edges, out.Edges)
	mergeY(out, oc, tc, conflicts)
	return out, conflicts
}

func sameObj(a, b *Obj) bool {
	if (a == nil) != (b == nil) {
		return false
	}
	return a == nil || len(diffFields(a.Fields, b.Fields)) == 0
}

func mergeOne(kind, id string, b, o, t *Obj, ours, theirs *State, strategy string, picks map[pickKey]string) (*Obj, []Conflict) {
	switch {
	case sameObj(t, b): // theirs did not touch it
		return o, nil
	case sameObj(o, b): // ours did not touch it
		return t, nil
	case sameObj(o, t): // both made the same change
		return o, nil
	}
	if o == nil || t == nil { // one deleted, the other changed
		c := Conflict{Kind: kind, ID: id}
		pick := picks[pickKey{kind, id, ""}]
		if pick == "" {
			pick = pickSide(strategy, func() bool { return deletionBeats(kind, id, o == nil, ours, theirs) })
		}
		if pick == "" {
			c.Resolved = ""
			return o, []Conflict{c} // keep ours until the caller decides
		}
		c.Resolved = pick
		if pick == "ours" {
			return o, []Conflict{c}
		}
		return t, []Conflict{c}
	}
	// both changed an existing object: field by field
	res := &Obj{Kind: o.Kind, From: o.From, To: o.To, Fields: map[string]json.RawMessage{}}
	names := map[string]bool{}
	for _, m := range []map[string]json.RawMessage{b.fieldsOrNil(), o.Fields, t.Fields} {
		for k := range m {
			names[k] = true
		}
	}
	var conflicts []Conflict
	for _, k := range sortedNames(names) {
		bv, bok := b.fieldsOrNil()[k]
		ov, ook := o.Fields[k]
		tv, tok := t.Fields[k]
		same := func(x json.RawMessage, xok bool, y json.RawMessage, yok bool) bool {
			return xok == yok && (!xok || sameValue(x, y))
		}
		var v json.RawMessage
		var vok bool
		switch {
		case same(ov, ook, tv, tok):
			v, vok = ov, ook
		case same(ov, ook, bv, bok):
			v, vok = tv, tok
		case same(tv, tok, bv, bok):
			v, vok = ov, ook
		default:
			c := Conflict{Kind: kind, ID: id, Field: k, Base: bv, Ours: ov, Theirs: tv}
			pick := picks[pickKey{kind, id, k}]
			if pick == "" {
				pick = pickSide(strategy, func() bool { return fieldStamp(kind, id, k, ours).Less(fieldStamp(kind, id, k, theirs)) })
			}
			c.Resolved = pick
			conflicts = append(conflicts, c)
			if pick == "theirs" {
				v, vok = tv, tok
			} else {
				v, vok = ov, ook
			}
		}
		if vok {
			res.Fields[k] = v
		}
	}
	return res, conflicts
}

func (o *Obj) fieldsOrNil() map[string]json.RawMessage {
	if o == nil {
		return nil
	}
	return o.Fields
}

// pickSide maps a strategy to "ours" / "theirs", or "" when it leaves the
// conflict to the user. theirsWins is asked only for lww.
func pickSide(strategy string, theirsWins func() bool) string {
	switch strategy {
	case StrategyOurs:
		return "ours"
	case StrategyTheirs:
		return "theirs"
	case StrategyLWW:
		if theirsWins() {
			return "theirs"
		}
		return "ours"
	}
	return ""
}

func objStamps(kind, id string, st *State) (fields map[string]Field, deleted *Stamp) {
	if kind == "card" {
		if c := st.Cards[id]; c != nil {
			return c.Fields, c.Deleted
		}
	} else if e := st.Edges[id]; e != nil {
		return e.Fields, e.Deleted
	}
	return nil, nil
}

func fieldStamp(kind, id, name string, st *State) Stamp {
	f, _ := objStamps(kind, id, st)
	return f[name].Stamp
}

// deletionBeats reports, for a delete-vs-change conflict, whether the side that
// deleted has the newer write (so the delete wins under lww). In the returned
// value true means "theirs wins".
func deletionBeats(kind, id string, oursDeleted bool, ours, theirs *State) bool {
	del, mod := ours, theirs
	if !oursDeleted {
		del, mod = theirs, ours
	}
	_, d := objStamps(kind, id, del)
	f, _ := objStamps(kind, id, mod)
	var newest Stamp
	for _, x := range f {
		if newest.Less(x.Stamp) {
			newest = x.Stamp
		}
	}
	deleteWins := d != nil && newest.Less(*d)
	// theirs wins when theirs deleted and the delete is newer, or theirs modified and the delete is not newer
	return deleteWins != oursDeleted
}

// Unresolved counts conflicts no strategy decided.
func Unresolved(cs []Conflict) int {
	n := 0
	for _, c := range cs {
		if c.Resolved == "" {
			n++
		}
	}
	return n
}

// SortConflicts orders conflicts by kind, id, field (Merge3 already returns them sorted).
func SortConflicts(cs []Conflict) {
	sort.SliceStable(cs, func(i, j int) bool {
		a, b := cs[i], cs[j]
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.ID != b.ID {
			return a.ID < b.ID
		}
		return a.Field < b.Field
	})
}

// mergeY gives every merged card the union of both sides' Yjs update lists.
// Rich text never conflicts: Yjs merges concurrent edits itself, and a list
// is just a set of updates. The exception is a field the plain mirror
// conflicted on and someone resolved (a pick or a strategy): then that side's
// list wins, so the text shown after the merge is the side that was chosen.
func mergeY(out, oc, tc *Content, conflicts []Conflict) {
	chosen := map[pickKey]string{}
	for _, c := range conflicts {
		if c.Kind == "card" && c.Field != "" && c.Resolved != "" && yFields[c.Field] {
			chosen[pickKey{"card", c.ID, c.Field}] = c.Resolved
		}
	}
	for id, x := range out.Cards {
		var ay, by map[string][][]byte
		if o := oc.Cards[id]; o != nil {
			ay = o.Y
		}
		if t := tc.Cards[id]; t != nil {
			by = t.Y
		}
		if len(ay) == 0 && len(by) == 0 {
			continue
		}
		y := map[string][][]byte{}
		names := map[string]bool{}
		for k := range ay {
			names[k] = true
		}
		for k := range by {
			names[k] = true
		}
		for k := range names {
			switch chosen[pickKey{"card", id, k}] {
			case "ours":
				y[k] = UnionUpdates(ay[k], nil)
			case "theirs":
				y[k] = UnionUpdates(by[k], nil)
			default:
				y[k] = UnionUpdates(ay[k], by[k])
			}
		}
		cp := *x
		cp.Y = y
		out.Cards[id] = &cp
	}
}
