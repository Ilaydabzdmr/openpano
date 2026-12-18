package doc

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"strings"
)

// Limits protect the server from oversized or hostile input.
type Limits struct {
	MaxOps        int   // ops per transaction
	MaxFieldBytes int   // size of one field value
	MaxWall       int64 // ops stamped later than this (ms) are refused (clock far in the future)
	YText         bool  // accept card.yupdate (rich text as Yjs updates)
}

// Caps on the update list of one rich-text field. The server cannot merge
// updates (it has no Yjs), so the list only grows; these stop runaway growth.
const (
	maxYUpdates = 100000
	maxYBytes   = 64 << 20
)

var yFields = map[string]bool{"text": true}

// DefaultLimits are the limits used by the server. MaxWall is filled per call.
var DefaultLimits = Limits{MaxOps: 500, MaxFieldBytes: 64 * 1024}

var hexColorRe = regexp.MustCompile(`^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$`)
var hashRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

var idRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// fieldSet builds a whitelist.
func fieldSet(names ...string) map[string]bool {
	m := make(map[string]bool, len(names))
	for _, n := range names {
		m[n] = true
	}
	return m
}

// cardSpecs is the whitelist of fields per card kind. A new kind is one line
// here plus a type check for each new field name in checkFieldType. pos and
// size (placement) and color (tint) are common to all kinds. note, heading and
// todo keep the wide set they always had, so boards written earlier stay valid.
var cardSpecs = map[string]map[string]bool{
	"note":      fieldSet("pos", "size", "color", "text", "title", "items"),
	"heading":   fieldSet("pos", "size", "color", "text", "title", "items"),
	"todo":      fieldSet("pos", "size", "color", "text", "title", "items"),
	"link":      fieldSet("pos", "size", "color", "url", "title", "description", "image", "site"),
	"swatch":    fieldSet("pos", "size", "color", "value", "title"),
	"boardlink": fieldSet("pos", "size", "color", "board", "title"),
	"comment":   fieldSet("pos", "size", "color", "text", "author", "resolved"),
	// file-bearing kinds: the bytes live in the blob store, the card holds only the hash
	"image": fieldSet("pos", "size", "color", "hash", "title", "alt", "name"),
	"audio": fieldSet("pos", "size", "color", "hash", "title", "name"),
	"video": fieldSet("pos", "size", "color", "hash", "title", "name"),
	"file":  fieldSet("pos", "size", "color", "hash", "title", "name"),
	// nesting and structured kinds (M5 part 2)
	"column":   fieldSet("pos", "size", "color", "title", "collapsed"),
	"table":    fieldSet("pos", "size", "color", "title"), // plus row.*, col.*, cell.*.* (dynamicField)
	"document": fieldSet("pos", "size", "color", "title", "text"),
	"map":      fieldSet("pos", "size", "color", "lat", "lng", "zoom", "label"),
	// line and strokes (M5 part 3). A line is a card of its own: both ends are points
	// relative to the card's top left, bend is the sideways bulge of the curve.
	"line": fieldSet("pos", "size", "color", "x1", "y1", "x2", "y2", "bend", "startArrow", "endArrow", "dashed", "weight", "label"),
	// sketch sits on the board with a fixed frame; drawing is a free-hand layer with no frame.
	// Both hold their strokes as strokes.<id> fields (strokes.go).
	"sketch":  fieldSet("pos", "size", "color", "title"),
	"drawing": fieldSet("pos", "size", "color"),
}

// A card of any kind except a column may sit in a column: parent names the column,
// order is its fractional-index key there (tree.go). Added to every spec at start-up.
func init() {
	for kind, spec := range cardSpecs {
		if kind != "column" {
			spec["parent"], spec["order"] = true, true
		}
	}
}

var (
	rowColRe = regexp.MustCompile(`^(row|col)\.[A-Za-z0-9_-]{1,32}$`)
	cellRe   = regexp.MustCompile(`^cell\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{1,32}$`)
)

const maxCellBytes = 2000

// allowFor says which field names a card of this kind may carry. Table fields are
// open-ended (one per row, column and cell), so they are matched by pattern.
func allowFor(kind string) func(string) bool {
	spec := cardSpecs[kind]
	return func(name string) bool {
		if spec[name] {
			return true
		}
		if (kind == "sketch" || kind == "drawing") && strokeFieldRe.MatchString(name) {
			return true
		}
		return kind == "table" && (rowColRe.MatchString(name) || cellRe.MatchString(name))
	}
}

func setAllow(m map[string]bool) func(string) bool { return func(n string) bool { return m[n] } }

// maxField caps the byte length of string fields that need a tighter limit than MaxFieldBytes.
var maxField = map[string]int{"url": 2048, "name": 255, "author": 64, "alt": 1024, "value": 9, "site": 120, "image": 2048}
var edgeFields = setAllow(map[string]bool{"label": true, "color": true})

// ErrDuplicate is returned by Validator.Check when the transaction was
// already accepted (same client, same or older cs). It is not a failure: the
// caller just acknowledges again.
var ErrDuplicate = errors.New("duplicate transaction")

// Validator checks transactions against a state plus the effects of
// transactions accepted earlier in the same batch that are not applied to the
// state yet (the actor validates a whole group-commit batch before fsync).
type Validator struct {
	st      *State
	lim     Limits
	cards   map[string]bool // created in batch
	edges   map[string]bool // created in batch
	gone    map[string]bool // cards deleted in batch
	clients map[string]uint64
	server  bool                            // server-made ops: restore allowed, null (= unset) field values allowed
	kinds   map[string]string               // kinds of cards created in batch
	cur     map[string]string               // kinds of cards created by the transaction being checked
	str     map[string]map[string]strokeRec // stroke fields written earlier in the batch (strokes.go)
	curStr  map[string]map[string]strokeRec // ... by the transaction being checked
}

// NewValidator starts a batch on top of st.
func NewValidator(st *State, lim Limits) *Validator {
	return &Validator{st: st, lim: lim, cards: map[string]bool{}, edges: map[string]bool{}, gone: map[string]bool{}, clients: map[string]uint64{}, kinds: map[string]string{}, str: map[string]map[string]strokeRec{}}
}

// kindOf is the kind of a card the transaction, the batch or the state knows.
func (v *Validator) kindOf(id string) string {
	if k, ok := v.cur[id]; ok {
		return k
	}
	if k, ok := v.kinds[id]; ok {
		return k
	}
	if c := v.st.Cards[id]; c != nil {
		return c.Kind
	}
	return ""
}

func (v *Validator) cardExists(id string, cards, gone map[string]bool) (exists, alive bool) {
	if cards[id] || v.cards[id] {
		return true, !(gone[id] || v.gone[id])
	}
	c := v.st.Cards[id]
	if c == nil {
		return false, false
	}
	return true, c.Deleted == nil && !gone[id] && !v.gone[id]
}

// NewServerValidator is NewValidator for ops the server makes itself (revert,
// merge): it additionally accepts card.restore / edge.restore and the value
// null, which unsets a field. Use it with Check(ServerClient, 0, ops).
func NewServerValidator(st *State, lim Limits) *Validator {
	v := NewValidator(st, lim)
	v.server = true
	return v
}

// Check validates a whole transaction. On success its effects are remembered
// for the rest of the batch; on failure nothing is remembered, so a rejected
// transaction leaves no trace (atomicity). The returned ops are a normalised
// copy (field values compacted); the caller's slice and maps are not touched.
func (v *Validator) Check(client string, cs uint64, in []Op) ([]Op, error) {
	last := v.st.Clients[client].CS
	if b, ok := v.clients[client]; ok {
		last = b
	}
	if cs != 0 && cs <= last {
		return nil, ErrDuplicate
	}
	if len(in) == 0 {
		return nil, errors.New("empty transaction")
	}
	if len(in) > v.lim.MaxOps {
		return nil, fmt.Errorf("too many ops (%d > %d)", len(in), v.lim.MaxOps)
	}
	ops := make([]Op, len(in))
	copy(ops, in)
	cards := map[string]bool{}
	edges := map[string]bool{}
	gone := map[string]bool{}
	v.cur = map[string]string{}
	v.curStr = map[string]map[string]strokeRec{}
	for i := range ops {
		if err := v.checkOp(client, &ops[i], cards, edges, gone); err != nil {
			return nil, fmt.Errorf("op %d (%s): %w", i, ops[i].Type, err)
		}
	}
	for k := range cards {
		v.cards[k] = true
	}
	for k := range edges {
		v.edges[k] = true
	}
	for k := range gone {
		v.gone[k] = true
	}
	for k, kind := range v.cur {
		v.kinds[k] = kind
	}
	v.commitStrokes()
	if cs != 0 {
		v.clients[client] = cs
	}
	return ops, nil
}

func (v *Validator) checkOp(client string, op *Op, cards, edges, gone map[string]bool) error {
	if !idRe.MatchString(op.ID) {
		return errors.New("bad id")
	}
	if op.Stamp.Client != client || op.Stamp.Wall <= 0 {
		return errors.New("bad stamp")
	}
	if v.lim.MaxWall > 0 && op.Stamp.Wall > v.lim.MaxWall {
		return errors.New("stamp too far in the future")
	}
	switch op.Type {
	case OpCardCreate:
		spec := cardSpecs[op.Kind]
		if spec == nil {
			return errors.New("unknown card kind")
		}
		if ex, _ := v.cardExists(op.ID, cards, gone); ex {
			return errors.New("card id already used")
		}
		f, err := v.checkFields(op.Fields, allowFor(op.Kind))
		if err != nil {
			return err
		}
		if err := v.checkParent(op.ID, f, cards, gone); err != nil {
			return err
		}
		if err := v.checkStrokes(op.ID, f); err != nil {
			return err
		}
		op.Fields = f
		cards[op.ID] = true
		v.cur[op.ID] = op.Kind
	case OpCardRestore:
		if !v.server {
			return errors.New("unknown op type")
		}
		if ex, alive := v.cardExists(op.ID, cards, gone); !ex || alive {
			return errors.New("card is not deleted")
		}
		f, err := v.checkFields(op.Fields, allowFor(v.kindOf(op.ID)))
		if err != nil {
			return err
		}
		op.Fields = f
		cards[op.ID] = true
	case OpEdgeRestore:
		if !v.server {
			return errors.New("unknown op type")
		}
		if e := v.st.Edges[op.ID]; e == nil || e.Deleted == nil || edges[op.ID] {
			return errors.New("edge is not deleted")
		}
		for _, end := range []string{v.st.Edges[op.ID].From, v.st.Edges[op.ID].To} {
			if _, alive := v.cardExists(end, cards, gone); !alive {
				return errors.New("edge end is missing or deleted")
			}
		}
		f, err := v.checkFields(op.Fields, edgeFields)
		if err != nil {
			return err
		}
		op.Fields = f
		edges[op.ID] = true
	case OpCardSet:
		if ex, _ := v.cardExists(op.ID, cards, gone); !ex {
			return errors.New("unknown card")
		}
		if len(op.Fields) == 0 {
			return errors.New("no fields")
		}
		f, err := v.checkFields(op.Fields, allowFor(v.kindOf(op.ID)))
		if err != nil {
			return err
		}
		if err := v.checkParent(op.ID, f, cards, gone); err != nil {
			return err
		}
		if err := v.checkStrokes(op.ID, f); err != nil {
			return err
		}
		op.Fields = f
		return nil
	case OpCardYUpdate:
		if !v.lim.YText {
			return errors.New("unknown op type")
		}
		if ex, alive := v.cardExists(op.ID, cards, gone); !ex || !alive {
			return errors.New("unknown card")
		}
		if c := v.st.Cards[op.ID]; c != nil && c.Kind != "note" && c.Kind != "document" {
			return errors.New("rich text is for notes and documents only")
		}
		if len(op.Fields) != 1 {
			return errors.New("want exactly one field")
		}
		f, err := v.checkYFields(op.ID, op.Fields)
		op.Fields = f
		return err
	case OpCardYReset:
		if !v.server {
			return errors.New("unknown op type")
		}
		if ex, alive := v.cardExists(op.ID, cards, gone); !ex || !alive {
			return errors.New("unknown card")
		}
		if len(op.Fields) != 1 {
			return errors.New("want exactly one field")
		}
		for name, raw := range op.Fields {
			var l [][]byte
			if !yFields[name] || json.Unmarshal(raw, &l) != nil {
				return fmt.Errorf("field %q: want a list of base64 updates", name)
			}
			n := 0
			for _, u := range l {
				n += len(u)
			}
			if len(l) > maxYUpdates || n > maxYBytes {
				return fmt.Errorf("field %q: update history is full", name)
			}
		}
		return nil
	case OpCardDelete:
		if ex, _ := v.cardExists(op.ID, cards, gone); !ex {
			return errors.New("unknown card")
		}
		gone[op.ID] = true
	case OpEdgeCreate:
		if !idRe.MatchString(op.From) || !idRe.MatchString(op.To) || op.From == op.To {
			return errors.New("bad edge ends")
		}
		if edges[op.ID] || v.edges[op.ID] || v.st.Edges[op.ID] != nil {
			return errors.New("edge id already used")
		}
		for _, end := range []string{op.From, op.To} {
			if _, alive := v.cardExists(end, cards, gone); !alive {
				return errors.New("edge end is missing or deleted")
			}
		}
		f, err := v.checkFields(op.Fields, edgeFields)
		if err != nil {
			return err
		}
		op.Fields = f
		edges[op.ID] = true
	case OpEdgeSet:
		if !(edges[op.ID] || v.edges[op.ID] || v.st.Edges[op.ID] != nil) {
			return errors.New("unknown edge")
		}
		if len(op.Fields) == 0 {
			return errors.New("no fields")
		}
		f, err := v.checkFields(op.Fields, edgeFields)
		op.Fields = f
		return err
	case OpEdgeDelete:
		if !(edges[op.ID] || v.edges[op.ID] || v.st.Edges[op.ID] != nil) {
			return errors.New("unknown edge")
		}
	default:
		return errors.New("unknown op type")
	}
	return nil
}

// checkFields validates the fields and returns a compacted copy of the map.
func (v *Validator) checkFields(fields map[string]json.RawMessage, allowed func(string) bool) (map[string]json.RawMessage, error) {
	if fields == nil {
		return nil, nil
	}
	out := make(map[string]json.RawMessage, len(fields))
	for name, raw := range fields {
		if !allowed(name) {
			return nil, fmt.Errorf("field %q not allowed", name)
		}
		if len(raw) > v.lim.MaxFieldBytes || (maxField[name] > 0 && len(raw) > 6*maxField[name]) {
			return nil, fmt.Errorf("field %q too large", name)
		}
		var buf bytes.Buffer
		if err := json.Compact(&buf, raw); err != nil {
			return nil, fmt.Errorf("field %q: invalid json", name)
		}
		out[name] = json.RawMessage(buf.Bytes())
		if v.server && buf.String() == "null" {
			continue // unset (server only)
		}
		if err := checkFieldType(name, buf.Bytes()); err != nil {
			return nil, fmt.Errorf("field %q: %w", name, err)
		}
	}
	return out, nil
}

// checkYFields validates a card.yupdate payload: a base64 string that is not
// empty and not too big, for a field that still has room for updates.
func (v *Validator) checkYFields(id string, fields map[string]json.RawMessage) (map[string]json.RawMessage, error) {
	out := make(map[string]json.RawMessage, 1)
	for name, raw := range fields {
		if !yFields[name] {
			return nil, fmt.Errorf("field %q has no rich text", name)
		}
		if len(raw) > v.lim.MaxFieldBytes {
			return nil, fmt.Errorf("field %q too large", name)
		}
		var u []byte
		if err := json.Unmarshal(raw, &u); err != nil || len(u) == 0 {
			return nil, fmt.Errorf("field %q: want a non-empty base64 string", name)
		}
		if c := v.st.Cards[id]; c != nil {
			n := 0
			for _, x := range c.Y[name] {
				n += len(x)
			}
			if len(c.Y[name]) >= maxYUpdates || n+len(u) > maxYBytes {
				return nil, fmt.Errorf("field %q: update history is full (compaction is not implemented)", name)
			}
		}
		var buf bytes.Buffer
		_ = json.Compact(&buf, raw)
		out[name] = json.RawMessage(buf.Bytes())
	}
	return out, nil
}

// checkParent: a card may name as parent only a live column, and never itself. Null
// (server unset) and "" mean "not in a column". The server's own restore ops skip
// this: a revert may bring back a card whose column is gone, and the card then
// simply shows on the board (tree.go).
func (v *Validator) checkParent(id string, f map[string]json.RawMessage, cards, gone map[string]bool) error {
	raw, ok := f["parent"]
	if !ok || (v.server && string(raw) == "null") {
		return nil
	}
	var p string
	_ = json.Unmarshal(raw, &p) // type already checked
	if p == "" {
		return nil
	}
	if p == id {
		return errors.New("a card cannot be its own parent")
	}
	if _, alive := v.cardExists(p, cards, gone); !alive || v.kindOf(p) != "column" {
		return errors.New("parent is not a live column")
	}
	return nil
}

func finite(p *float64) bool { return p != nil && !math.IsNaN(*p) && !math.IsInf(*p, 0) }

func strictDecode(raw []byte, dst any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	return d.Decode(dst)
}

func checkFieldType(name string, raw []byte) error {
	if strings.HasPrefix(name, "row.") || strings.HasPrefix(name, "col.") {
		var s string // "" removes the row or column
		if err := json.Unmarshal(raw, &s); err != nil || (s != "" && !ValidKey(s)) {
			return errors.New("want a fractional index key or \"\" (removed)")
		}
		return nil
	}
	if isStrokeField(name) {
		return checkStrokeValue(raw)
	}
	if strings.HasPrefix(name, "cell.") {
		var s string
		if err := json.Unmarshal(raw, &s); err != nil || len(s) > maxCellBytes {
			return fmt.Errorf("want a string of at most %d bytes", maxCellBytes)
		}
		return nil
	}
	switch name {
	case "pos":
		var p struct{ X, Y *float64 }
		if err := strictDecode(raw, &p); err != nil || !finite(p.X) || !finite(p.Y) {
			return errors.New("want {x,y} numbers")
		}
	case "size":
		var p struct{ W, H *float64 }
		if err := strictDecode(raw, &p); err != nil || !finite(p.W) || !finite(p.H) || *p.W <= 0 || *p.H <= 0 {
			return errors.New("want {w,h} positive numbers")
		}
	case "text", "title", "color", "label", "description", "author", "alt", "name", "site":
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return errors.New("want string")
		}
		if n := maxField[name]; n > 0 && len(s) > n {
			return fmt.Errorf("longer than %d bytes", n)
		}
	case "url", "image": // image: a preview picture address the user gave; the server never fetches it
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return errors.New("want string")
		}
		if s == "" {
			return nil // a card that has no address yet
		}
		u, err := url.Parse(s)
		if err != nil || len(s) > maxField["url"] || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return errors.New("want an http or https address")
		}
	case "value":
		var s string
		if err := json.Unmarshal(raw, &s); err != nil || !hexColorRe.MatchString(s) {
			return errors.New("want a color like #rgb, #rrggbb or #rrggbbaa")
		}
	case "board":
		var s string
		if err := json.Unmarshal(raw, &s); err != nil || (s != "" && !idRe.MatchString(s)) {
			return errors.New("want a board id")
		}
	case "hash":
		var s string
		if err := json.Unmarshal(raw, &s); err != nil || !hashRe.MatchString(s) {
			return errors.New("want a 64 character lowercase hex SHA-256")
		}
	case "parent":
		var s string
		if err := json.Unmarshal(raw, &s); err != nil || (s != "" && !idRe.MatchString(s)) {
			return errors.New("want a column id or \"\"")
		}
	case "order":
		var s string
		if err := json.Unmarshal(raw, &s); err != nil || !ValidKey(s) {
			return errors.New("want a fractional index key (digits 0-9A-Za-z, not ending in 0)")
		}
	case "lat", "lng":
		var f *float64
		lim := 90.0
		if name == "lng" {
			lim = 180
		}
		if err := json.Unmarshal(raw, &f); err != nil || !finite(f) || *f < -lim || *f > lim {
			return fmt.Errorf("want a number between -%g and %g", lim, lim)
		}
	case "zoom":
		var f *float64
		if err := json.Unmarshal(raw, &f); err != nil || !finite(f) || *f != math.Trunc(*f) || *f < 0 || *f > 19 {
			return errors.New("want a whole number from 0 to 19")
		}
	case "x1", "y1", "x2", "y2", "bend":
		var f *float64
		if err := json.Unmarshal(raw, &f); err != nil || !finite(f) || math.Abs(*f) > 1e6 {
			return errors.New("want a number within 1e6")
		}
	case "weight":
		var f *float64
		if err := json.Unmarshal(raw, &f); err != nil || !finite(f) || *f < 1 || *f > 32 {
			return errors.New("want a number from 1 to 32")
		}
	case "resolved", "collapsed", "startArrow", "endArrow", "dashed":
		var b bool
		if err := json.Unmarshal(raw, &b); err != nil {
			return errors.New("want true or false")
		}
	case "items":
		var items []struct {
			ID   *string `json:"id"`
			Text *string `json:"text"`
			Done *bool   `json:"done"`
		}
		if err := json.Unmarshal(raw, &items); err != nil || len(items) > 500 {
			return errors.New("want list of {id,text,done}")
		}
		for _, it := range items {
			if it.ID == nil || it.Text == nil || it.Done == nil {
				return errors.New("want list of {id,text,done}")
			}
		}
	}
	return nil
}
