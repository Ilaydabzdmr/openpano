// Package doc is the deterministic core of a board: the data model, the
// operations that change it, the validation rules and the merge (conflict)
// rules. It has no I/O and no goroutines, so it can be tested in isolation and
// re-implemented byte-for-byte on the client (see protocol/testdata).
package doc

// Stamp is a hybrid logical clock value. Two stamps are totally ordered:
// first by Wall (milliseconds), then by Counter, then by Client id as the
// final deterministic tie-break. Every field write carries the stamp of the
// client that made it; the higher stamp wins (last-writer-wins).
type Stamp struct {
	Wall    int64  `json:"w"`
	Counter uint32 `json:"c"`
	Client  string `json:"n"`
}

// Less reports whether a is strictly older than b.
func (a Stamp) Less(b Stamp) bool {
	if a.Wall != b.Wall {
		return a.Wall < b.Wall
	}
	if a.Counter != b.Counter {
		return a.Counter < b.Counter
	}
	return a.Client < b.Client
}

// IsZero reports whether the stamp was never set.
func (a Stamp) IsZero() bool { return a == Stamp{} }
