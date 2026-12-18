package doc

import (
	"encoding/json"
	"sort"
)

// Nesting. A card sits in a column when its `parent` field names that column;
// its place in the column is its `order` key (fractional index, frac.go). Both
// are ordinary LWW fields of the child, so moving a card or inserting between
// two others touches one card and merges like any other field.
//
// Deleting a column does not touch its children. They stop being children
// because their parent is gone (Parent returns ""), and the board shows them at
// their own `pos`, which they keep while nested. Restoring the column (revert,
// merge) makes them children again. Nothing is rewritten, so there is no
// delete-versus-move race to resolve.

func strField(c *Card, name string) string {
	f, ok := c.Fields[name]
	if !ok {
		return ""
	}
	var s string
	if json.Unmarshal(f.Value, &s) != nil {
		return ""
	}
	return s
}

// Parent is the live column that holds card id, or "".
func (s *State) Parent(id string) string {
	c := s.Cards[id]
	if c == nil || c.Deleted != nil || c.Kind == "column" {
		return ""
	}
	p := strField(c, "parent")
	if p == "" {
		return ""
	}
	if col := s.Cards[p]; col == nil || col.Deleted != nil || col.Kind != "column" {
		return ""
	}
	return p
}

// Children lists the live cards in column col, in order: by `order` key, ties by card id.
func (s *State) Children(col string) []string {
	var out []string
	for id := range s.Cards {
		if s.Parent(id) == col {
			out = append(out, id)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := strField(s.Cards[out[i]], "order"), strField(s.Cards[out[j]], "order")
		if a != b {
			return a < b
		}
		return out[i] < out[j]
	})
	return out
}

// Table layout. A table keeps its shape and its text in per-cell fields:
//
//	row.<rid>        order key of a row ("" = row removed)
//	col.<cid>        order key of a column ("" = column removed)
//	cell.<rid>.<cid> the text of one cell
//
// Two people editing different cells write different fields, so both edits
// survive. Cells of removed rows and columns stay in the fields and are ignored.

// TableAxis lists live row (axis "row") or column (axis "col") ids of a table in order.
func (s *State) TableAxis(id, axis string) []string {
	c := s.Cards[id]
	if c == nil || c.Deleted != nil || c.Kind != "table" {
		return nil
	}
	type kv struct{ id, key string }
	var l []kv
	pre := axis + "."
	for name := range c.Fields {
		if len(name) > len(pre) && name[:len(pre)] == pre {
			if k := strField(c, name); k != "" {
				l = append(l, kv{name[len(pre):], k})
			}
		}
	}
	sort.Slice(l, func(i, j int) bool {
		if l[i].key != l[j].key {
			return l[i].key < l[j].key
		}
		return l[i].id < l[j].id
	})
	out := make([]string, len(l))
	for i := range l {
		out[i] = l[i].id
	}
	return out
}

// Cell is the text of one table cell ("" when empty, removed or unknown).
func (s *State) Cell(id, row, col string) string {
	c := s.Cards[id]
	if c == nil || c.Deleted != nil {
		return ""
	}
	return strField(c, "cell."+row+"."+col)
}
