package doc

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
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

var idRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

var cardKinds = map[string]bool{"note": true, "heading": true, "todo": true}

var cardFields = map[string]bool{"pos": true, "size": true, "text": true, "title": true, "items": true, "color": true}
var edgeFields = map[string]bool{"label": true, "color": true}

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
	server  bool // server-made ops: restore allowed, null (= unset) field values allowed
}

// NewValidator starts a batch on top of st.
func NewValidator(st *State, lim Limits) *Validator {
	return &Validator{st: st, lim: lim, cards: map[string]bool{}, edges: map[string]bool{}, gone: map[string]bool{}, clients: map[string]uint64{}}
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
		if !cardKinds[op.Kind] {
			return errors.New("unknown card kind")
		}
		if ex, _ := v.cardExists(op.ID, cards, gone); ex {
			return errors.New("card id already used")
		}
		f, err := v.checkFields(op.Fields, cardFields)
		if err != nil {
			return err
		}
		op.Fields = f
		cards[op.ID] = true
	case OpCardRestore:
		if !v.server {
			return errors.New("unknown op type")
		}
		if ex, alive := v.cardExists(op.ID, cards, gone); !ex || alive {
			return errors.New("card is not deleted")
		}
		f, err := v.checkFields(op.Fields, cardFields)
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
		f, err := v.checkFields(op.Fields, cardFields)
		op.Fields = f
		return err
	case OpCardYUpdate:
		if !v.lim.YText {
			return errors.New("unknown op type")
		}
		if ex, alive := v.cardExists(op.ID, cards, gone); !ex || !alive {
			return errors.New("unknown card")
		}
		if c := v.st.Cards[op.ID]; c != nil && c.Kind != "note" {
			return errors.New("rich text is for notes only")
		}
		if len(op.Fields) != 1 {
			return errors.New("want exactly one field")
		}
		f, err := v.checkYFields(op.ID, op.Fields)
		op.Fields = f
		return err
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
func (v *Validator) checkFields(fields map[string]json.RawMessage, allowed map[string]bool) (map[string]json.RawMessage, error) {
	if fields == nil {
		return nil, nil
	}
	out := make(map[string]json.RawMessage, len(fields))
	for name, raw := range fields {
		if !allowed[name] {
			return nil, fmt.Errorf("field %q not allowed", name)
		}
		if len(raw) > v.lim.MaxFieldBytes {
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

func finite(p *float64) bool { return p != nil && !math.IsNaN(*p) && !math.IsInf(*p, 0) }

func strictDecode(raw []byte, dst any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	return d.Decode(dst)
}

func checkFieldType(name string, raw []byte) error {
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
	case "text", "title", "color", "label":
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return errors.New("want string")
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
