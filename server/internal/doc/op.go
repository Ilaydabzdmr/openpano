package doc

import "encoding/json"

// Operation types. The first word is the object kind, the second the action.
const (
	OpCardCreate = "card.create"
	OpCardSet    = "card.set"
	OpCardDelete = "card.delete"
	OpEdgeCreate = "edge.create"
	OpEdgeSet    = "edge.set"
	OpEdgeDelete = "edge.delete"

	// OpCardYUpdate appends one Yjs update to a rich-text field of a note
	// (docs/mimari.md, "zengin metin"). Fields holds {name: base64 update}. The
	// server never reads the update: it orders, stores and forwards it. Only
	// accepted when Limits.YText is on.
	OpCardYUpdate = "card.yupdate"

	// Server-only ops. A client that sends one is rejected as "unknown op type".
	// They are produced by revert, checkout and merge (docs/mimari.md, "geri getirme").
	OpCardRestore = "card.restore"
	OpEdgeRestore = "edge.restore"

	// OpCardYReset replaces the whole update list of a rich-text field. Fields
	// holds {name: [base64 update, ...]}; an empty list clears it. Revert and
	// merge use it to bring a note's text back to a version or to the union
	// of two branches (docs/mimari.md, "Yjs ve sürümler").
	OpCardYReset = "card.yreset"
)

// ServerClient is the stamp client id of ops the server makes itself. It does
// not match the client id pattern, so no connection can ever claim it.
const ServerClient = "$server"

// Op is one change. A transaction is a list of ops that is applied
// all-or-nothing. Fields maps a field name to its new JSON value; each field
// is merged independently of the others.
type Op struct {
	Type   string                     `json:"type"`
	ID     string                     `json:"id"`
	Stamp  Stamp                      `json:"stamp"`
	Kind   string                     `json:"kind,omitempty"` // card.create
	From   string                     `json:"from,omitempty"` // edge.create
	To     string                     `json:"to,omitempty"`   // edge.create
	Fields map[string]json.RawMessage `json:"fields,omitempty"`
}

// Commit is a transaction after the server accepted it: it has a sequence
// number and is what the write-ahead log stores and what clients receive.
type Commit struct {
	Seq    uint64 `json:"seq"`
	Client string `json:"client"`
	CS     uint64 `json:"cs"` // client's own transaction counter, for de-duplication
	At     int64  `json:"at"` // server wall clock, ms; informational and for pruning
	Ops    []Op   `json:"ops"`
}
