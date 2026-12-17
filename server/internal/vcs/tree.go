package vcs

import (
	"encoding/json"
	"fmt"
	"sort"

	"github.com/pano-playground/server/internal/doc"
)

// Entry names one card or edge of a tree and the blob that holds it.
type Entry struct {
	ID   string `json:"id"`
	Hash Hash   `json:"h"`
}

// Tree is the board at one moment: every card and edge (tombstones included,
// so a tree rebuilds the exact state) as a sorted list of blob hashes.
// Two states that differ in one card share every other blob.
type Tree struct {
	Cards []Entry `json:"cards"`
	Edges []Entry `json:"edges"`
}

// Commit is a version mark. Seq is the board's WAL position when it was made.
type Commit struct {
	Tree    Hash   `json:"tree"`
	Parents []Hash `json:"parents"`
	Author  string `json:"author"`
	Message string `json:"message"`
	Time    int64  `json:"time"` // ms
	Seq     uint64 `json:"seq"`
}

// Obj is an object built in memory but not written yet.
type Obj struct {
	Kind string
	Data []byte
	Hash Hash
}

// Prepared is a state turned into objects, ready to write. Building it is pure
// CPU work, so the board actor can do it quickly and hand the disk writes to
// somebody else.
type Prepared struct {
	Objs []Obj // leaves first, the tree last
	Tree Hash
	Seq  uint64
}

// Prepare serialises st into blobs and a tree. Client marks are not part of a
// version (they are connection bookkeeping, not board content).
func Prepare(st *doc.State) (*Prepared, error) {
	p := &Prepared{Seq: st.Seq}
	var tree Tree
	add := func(v any) (Hash, error) {
		b, err := json.Marshal(v)
		if err != nil {
			return "", err
		}
		h := HashOf(KindBlob, b)
		p.Objs = append(p.Objs, Obj{KindBlob, b, h})
		return h, nil
	}
	for _, id := range sortedKeys(st.Cards) {
		h, err := add(st.Cards[id])
		if err != nil {
			return nil, err
		}
		tree.Cards = append(tree.Cards, Entry{id, h})
	}
	for _, id := range sortedKeys(st.Edges) {
		h, err := add(st.Edges[id])
		if err != nil {
			return nil, err
		}
		tree.Edges = append(tree.Edges, Entry{id, h})
	}
	tb, err := json.Marshal(tree)
	if err != nil {
		return nil, err
	}
	p.Tree = HashOf(KindTree, tb)
	p.Objs = append(p.Objs, Obj{KindTree, tb, p.Tree})
	return p, nil
}

func sortedKeys[V any](m map[string]V) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

// WriteObjects writes the objects of p and reports how many were new.
func (s *Store) WriteObjects(p *Prepared) (written, deduped int, err error) {
	for _, o := range p.Objs {
		_, fresh, err := s.Put(o.Kind, o.Data)
		if err != nil {
			return written, deduped, err
		}
		if fresh {
			written++
		} else {
			deduped++
		}
	}
	return written, deduped, nil
}

// PutCommit stores a commit object.
func (s *Store) PutCommit(c Commit) (Hash, error) {
	b, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	h, _, err := s.Put(KindCommit, b)
	return h, err
}

// GetCommit reads a commit object.
func (s *Store) GetCommit(h Hash) (Commit, error) {
	var c Commit
	kind, b, err := s.Get(h)
	if err != nil {
		return c, err
	}
	if kind != KindCommit {
		return c, fmt.Errorf("object %s is a %s, not a commit", h.Short(), kind)
	}
	return c, json.Unmarshal(b, &c)
}

// GetTree reads a tree object.
func (s *Store) GetTree(h Hash) (Tree, error) {
	var t Tree
	kind, b, err := s.Get(h)
	if err != nil {
		return t, err
	}
	if kind != KindTree {
		return t, fmt.Errorf("object %s is a %s, not a tree", h.Short(), kind)
	}
	return t, json.Unmarshal(b, &t)
}

// LoadState rebuilds the board state a tree describes. Seq is 0 and Clients is
// empty: a state loaded from a version is a fresh starting point.
func (s *Store) LoadState(treeHash Hash) (*doc.State, error) {
	t, err := s.GetTree(treeHash)
	if err != nil {
		return nil, err
	}
	st := doc.NewState()
	for _, e := range t.Cards {
		b, err := s.GetBlob(e.Hash)
		if err != nil {
			return nil, fmt.Errorf("card %s: %w", e.ID, err)
		}
		c := &doc.Card{}
		if err := json.Unmarshal(b, c); err != nil {
			return nil, err
		}
		st.Cards[e.ID] = c
	}
	for _, e := range t.Edges {
		b, err := s.GetBlob(e.Hash)
		if err != nil {
			return nil, fmt.Errorf("edge %s: %w", e.ID, err)
		}
		ed := &doc.Edge{}
		if err := json.Unmarshal(b, ed); err != nil {
			return nil, err
		}
		st.Edges[e.ID] = ed
	}
	return st, nil
}
