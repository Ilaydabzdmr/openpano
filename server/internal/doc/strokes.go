package doc

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
)

// Strokes (sketch and drawing cards).
//
// A stroke is one field of its card, strokes.<id>, and never changes after it is
// written. Its value is a small JSON object {"c": color, "w": width, "p": [x0,y0,x1,y1,...]};
// deleting a stroke writes the tombstone "" over it. Because every stroke is its own
// field, two people drawing at once write different fields and both strokes survive the
// merge; nothing is shared that could conflict. The only LWW race left is delete against
// delete, which is harmless.
//
// The server enforces the rule "write once, then only tombstone" for client ops. Its own
// revert and merge ops are exempt: they bring back older values on purpose.
const (
	maxStrokeCoords    = 4000    // numbers in p (2000 points)
	maxStrokesPerCard  = 2000    // fields strokes.*, tombstones included
	maxStrokeCardBytes = 4 << 20 // sum of the stored values of one card
	maxStrokeCoord     = 1e6
	maxStrokeWidth     = 64
)

var strokeFieldRe = regexp.MustCompile(`^strokes\.[A-Za-z0-9_-]{1,32}$`)

// Stroke is the decoded form of a strokes.<id> value.
type Stroke struct {
	ID string
	C  string    `json:"c"`
	W  float64   `json:"w"`
	P  []float64 `json:"p"`
}

func isStrokeField(name string) bool { return strings.HasPrefix(name, "strokes.") }

// checkStrokeValue is the type check of one strokes.<id> value.
func checkStrokeValue(raw []byte) error {
	var tomb string
	if json.Unmarshal(raw, &tomb) == nil {
		if tomb != "" {
			return errors.New(`want a stroke object or "" (deleted)`)
		}
		return nil
	}
	var s struct {
		C *string   `json:"c"`
		W *float64  `json:"w"`
		P []float64 `json:"p"`
	}
	if err := strictDecode(raw, &s); err != nil || s.C == nil || s.W == nil || s.P == nil {
		return errors.New(`want {"c":color,"w":width,"p":[x,y,...]}`)
	}
	if !hexColorRe.MatchString(*s.C) {
		return errors.New("stroke color: want #rgb, #rrggbb or #rrggbbaa")
	}
	if !finite(s.W) || *s.W <= 0 || *s.W > maxStrokeWidth {
		return fmt.Errorf("stroke width: want a number in (0, %d]", maxStrokeWidth)
	}
	if len(s.P) < 2 || len(s.P)%2 != 0 || len(s.P) > maxStrokeCoords {
		return fmt.Errorf("stroke points: want an even count from 2 to %d numbers", maxStrokeCoords)
	}
	for _, f := range s.P {
		if math.IsNaN(f) || math.IsInf(f, 0) || math.Abs(f) > maxStrokeCoord {
			return errors.New("stroke points: numbers must be finite and within 1e6")
		}
	}
	return nil
}

type strokeRec struct {
	n    int // stored size
	tomb bool
}

// strokeOf is what the card holds under a stroke field: this transaction, the batch, the state.
func (v *Validator) strokeOf(id, name string) (strokeRec, bool) {
	if r, ok := v.curStr[id][name]; ok {
		return r, true
	}
	if r, ok := v.str[id][name]; ok {
		return r, true
	}
	if c := v.st.Cards[id]; c != nil {
		if f, ok := c.Fields[name]; ok && !isNull(f.Value) {
			return strokeRec{len(f.Value), string(f.Value) == `""`}, true
		}
	}
	return strokeRec{}, false
}

// strokeTotals counts the stroke fields of a card and the bytes they hold.
func (v *Validator) strokeTotals(id string) (count, bytes int) {
	sizes := map[string]int{}
	if c := v.st.Cards[id]; c != nil {
		for name, f := range c.Fields {
			if isStrokeField(name) {
				sizes[name] = len(f.Value)
			}
		}
	}
	for name, r := range v.str[id] {
		sizes[name] = r.n
	}
	for name, r := range v.curStr[id] {
		sizes[name] = r.n
	}
	for _, n := range sizes {
		count++
		bytes += n
	}
	return
}

// checkStrokes enforces immutability and the per-card limits for the (already type
// checked) stroke fields of one op, and remembers them for the rest of the transaction.
func (v *Validator) checkStrokes(id string, f map[string]json.RawMessage) error {
	names := make([]string, 0, len(f))
	for name := range f {
		if isStrokeField(name) {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return nil
	}
	sort.Strings(names)
	for _, name := range names {
		val := f[name]
		if v.server {
			if string(val) == "null" {
				continue
			}
		} else if old, ok := v.strokeOf(id, name); ok {
			if old.tomb {
				return fmt.Errorf("%s: a deleted stroke cannot come back", name)
			}
			if string(val) != `""` {
				return fmt.Errorf("%s: a stroke cannot be changed, only deleted", name)
			}
		}
		if v.curStr[id] == nil {
			v.curStr[id] = map[string]strokeRec{}
		}
		v.curStr[id][name] = strokeRec{len(val), string(val) == `""`}
	}
	if v.server {
		return nil
	}
	if n, b := v.strokeTotals(id); n > maxStrokesPerCard || b > maxStrokeCardBytes {
		return fmt.Errorf("too many strokes on one card (%d strokes, %d bytes; limits %d, %d)", n, b, maxStrokesPerCard, maxStrokeCardBytes)
	}
	return nil
}

// commitStrokes keeps the effects of a successful transaction for the rest of the batch.
func (v *Validator) commitStrokes() {
	for id, m := range v.curStr {
		if v.str[id] == nil {
			v.str[id] = map[string]strokeRec{}
		}
		for name, r := range m {
			v.str[id][name] = r
		}
	}
}

// Strokes returns the live strokes of a card, oldest first (write time, then id).
func (s *State) Strokes(id string) []Stroke {
	c := s.Cards[id]
	if c == nil || c.Deleted != nil {
		return nil
	}
	type item struct {
		Stroke
		st Stamp
	}
	var items []item
	for name, f := range c.Fields {
		if !isStrokeField(name) || string(f.Value) == `""` || isNull(f.Value) {
			continue
		}
		var k Stroke
		if json.Unmarshal(f.Value, &k) != nil {
			continue
		}
		k.ID = strings.TrimPrefix(name, "strokes.")
		items = append(items, item{k, f.Stamp})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].st != items[j].st {
			return items[i].st.Less(items[j].st)
		}
		return items[i].ID < items[j].ID
	})
	out := make([]Stroke, len(items))
	for i, it := range items {
		out[i] = it.Stroke
	}
	return out
}
