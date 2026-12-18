package doc

import (
	"encoding/json"
	"sort"
)

// Field is one LWW register: a value and the stamp of the write that set it.
type Field struct {
	Value json.RawMessage `json:"v"`
	Stamp Stamp           `json:"s"`
}

// Card is a node on the board. Deleted is a tombstone: once set the card is
// gone for good (see docs/mimari.md, "silme"), and its fields are dropped.
type Card struct {
	ID      string           `json:"id"`
	Kind    string           `json:"kind"`
	Created Stamp            `json:"created"`
	Fields  map[string]Field `json:"fields,omitempty"`
	Deleted *Stamp           `json:"deleted,omitempty"`
	Revived *Stamp           `json:"revived,omitempty"` // stamp of the last card.restore; older deletes are ignored
	// Y holds the rich-text fields: per field name, the Yjs updates in seq
	// order. They are opaque to the server and are kept on delete, so a restore
	// brings the text back. JSON encodes each update as base64.
	Y map[string][][]byte `json:"y,omitempty"`
}

// Edge connects two cards. It is shown only while both cards are alive.
type Edge struct {
	ID      string           `json:"id"`
	From    string           `json:"from"`
	To      string           `json:"to"`
	Created Stamp            `json:"created"`
	Fields  map[string]Field `json:"fields,omitempty"`
	Deleted *Stamp           `json:"deleted,omitempty"`
	Revived *Stamp           `json:"revived,omitempty"`
}

// Mark remembers the last transaction accepted from a client so a resend after
// a reconnect is recognised and not applied twice.
type Mark struct {
	CS  uint64 `json:"cs"`
	Seq uint64 `json:"seq"`
	At  int64  `json:"at"`
}

// State is the whole board. It is also the snapshot file format.
type State struct {
	Seq     uint64           `json:"seq"`
	Cards   map[string]*Card `json:"cards"`
	Edges   map[string]*Edge `json:"edges"`
	Clients map[string]Mark  `json:"clients"`
}

// NewState returns an empty board.
func NewState() *State {
	return &State{Cards: map[string]*Card{}, Edges: map[string]*Edge{}, Clients: map[string]Mark{}}
}

// Normalize makes maps non-nil after unmarshalling a snapshot.
func (s *State) Normalize() {
	if s.Cards == nil {
		s.Cards = map[string]*Card{}
	}
	if s.Edges == nil {
		s.Edges = map[string]*Edge{}
	}
	if s.Clients == nil {
		s.Clients = map[string]Mark{}
	}
}

// Marshal returns the canonical JSON of the state (map keys are sorted by
// encoding/json, so equal states give equal bytes).
func (s *State) Marshal() ([]byte, error) { return json.Marshal(s) }

func mergeFields(dst map[string]Field, src map[string]json.RawMessage, st Stamp) map[string]Field {
	if dst == nil {
		dst = map[string]Field{}
	}
	for name, v := range src {
		cur, ok := dst[name]
		if !ok || cur.Stamp.Less(st) {
			dst[name] = Field{Value: v, Stamp: st}
		}
	}
	return dst
}

// Apply applies one already-validated op. It is idempotent and, for ops that
// arrive in causal order (create before set/delete), commutative: the final
// state does not depend on the order concurrent ops arrive in.
func (s *State) Apply(op Op) {
	switch op.Type {
	case OpCardCreate:
		if _, ok := s.Cards[op.ID]; ok {
			return
		}
		s.Cards[op.ID] = &Card{ID: op.ID, Kind: op.Kind, Created: op.Stamp, Fields: mergeFields(nil, op.Fields, op.Stamp)}
	case OpCardSet:
		if c := s.Cards[op.ID]; c != nil && c.Deleted == nil {
			c.Fields = mergeFields(c.Fields, op.Fields, op.Stamp)
		}
	case OpCardYUpdate:
		if c := s.Cards[op.ID]; c != nil && c.Deleted == nil {
			for name, raw := range op.Fields {
				var u []byte
				if json.Unmarshal(raw, &u) == nil && len(u) > 0 {
					if c.Y == nil {
						c.Y = map[string][][]byte{}
					}
					c.Y[name] = append(c.Y[name], u)
				}
			}
		}
	case OpCardYReset:
		if c := s.Cards[op.ID]; c != nil && c.Deleted == nil {
			for name, raw := range op.Fields {
				var l [][]byte
				if json.Unmarshal(raw, &l) != nil {
					continue
				}
				if len(l) == 0 {
					delete(c.Y, name)
					continue
				}
				if c.Y == nil {
					c.Y = map[string][][]byte{}
				}
				c.Y[name] = l
			}
		}
	case OpCardDelete:
		if c := s.Cards[op.ID]; c != nil && (c.Deleted == nil || c.Deleted.Less(op.Stamp)) && !(c.Revived != nil && op.Stamp.Less(*c.Revived)) {
			st := op.Stamp
			c.Deleted = &st
			c.Fields = nil
		}
	case OpCardRestore:
		// Brings a tombstoned card back with the op's fields. Only the server
		// makes this op; a delete older than the restore can no longer win.
		if c := s.Cards[op.ID]; c != nil && c.Deleted != nil && c.Deleted.Less(op.Stamp) {
			st := op.Stamp
			c.Deleted, c.Revived = nil, &st
			c.Fields = mergeFields(nil, op.Fields, st)
		}
	case OpEdgeRestore:
		if e := s.Edges[op.ID]; e != nil && e.Deleted != nil && e.Deleted.Less(op.Stamp) {
			st := op.Stamp
			e.Deleted, e.Revived = nil, &st
			e.Fields = mergeFields(nil, op.Fields, st)
		}
	case OpEdgeCreate:
		if _, ok := s.Edges[op.ID]; ok {
			return
		}
		s.Edges[op.ID] = &Edge{ID: op.ID, From: op.From, To: op.To, Created: op.Stamp, Fields: mergeFields(nil, op.Fields, op.Stamp)}
	case OpEdgeSet:
		if e := s.Edges[op.ID]; e != nil && e.Deleted == nil {
			e.Fields = mergeFields(e.Fields, op.Fields, op.Stamp)
		}
	case OpEdgeDelete:
		if e := s.Edges[op.ID]; e != nil && (e.Deleted == nil || e.Deleted.Less(op.Stamp)) && !(e.Revived != nil && op.Stamp.Less(*e.Revived)) {
			st := op.Stamp
			e.Deleted = &st
			e.Fields = nil
		}
	}
}

// ApplyCommit applies every op of a commit and records the sequence number and
// the client's transaction counter. Commits must be applied in seq order.
func (s *State) ApplyCommit(c Commit) {
	for _, op := range c.Ops {
		s.Apply(op)
	}
	s.Seq = c.Seq
	if c.Client != "" && c.CS != 0 { // server-made commits (cs 0) leave no client mark
		s.Clients[c.Client] = Mark{CS: c.CS, Seq: c.Seq, At: c.At}
	}
}

// PruneClients drops client marks not touched since olderThan (ms).
func (s *State) PruneClients(olderThan int64) {
	for id, m := range s.Clients {
		if m.At < olderThan {
			delete(s.Clients, id)
		}
	}
}

// CardAlive reports whether a card exists and is not deleted.
func (s *State) CardAlive(id string) bool {
	c := s.Cards[id]
	return c != nil && c.Deleted == nil
}

// VisibleIDs returns sorted ids of live cards and live edges whose both ends
// are live. Handy for tests and debugging.
func (s *State) VisibleIDs() (cards, edges []string) {
	for id, c := range s.Cards {
		if c.Deleted == nil {
			cards = append(cards, id)
		}
	}
	for id, e := range s.Edges {
		if e.Deleted == nil && s.CardAlive(e.From) && s.CardAlive(e.To) {
			edges = append(edges, id)
		}
	}
	sort.Strings(cards)
	sort.Strings(edges)
	return
}
