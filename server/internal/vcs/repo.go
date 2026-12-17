package vcs

import (
	"container/heap"
	"fmt"
	"sort"
)

// MainBranch is the name of the branch the original board (the one without a
// "branch" in its address) is on.
const MainBranch = "main"

// Repo is the version history of one board: objects plus refs, in the board's directory.
type Repo struct {
	Store *Store
	Refs  *Refs
}

// OpenRepo opens the repository under dir.
func OpenRepo(dir string, noSync bool) (*Repo, error) {
	s, err := OpenStore(dir, noSync)
	if err != nil {
		return nil, err
	}
	r, err := OpenRefs(dir, noSync)
	if err != nil {
		return nil, err
	}
	return &Repo{Store: s, Refs: r}, nil
}

// Record writes the objects of p, makes a commit with the given parents and
// moves branch from expectOld to it by CAS. Order matters for crash safety:
// objects first, ref last, so a crash leaves at worst unreferenced objects.
// If the ref moved meanwhile the error is ErrRefMoved and the history is unchanged.
func (r *Repo) Record(p *Prepared, branch string, expectOld Hash, parents []Hash, author, message string, nowMs int64) (Hash, error) {
	if !ValidRefName(branch) {
		return "", fmt.Errorf("bad branch name %q", branch)
	}
	if _, _, err := r.Store.WriteObjects(p); err != nil {
		return "", err
	}
	h, err := r.Store.PutCommit(Commit{Tree: p.Tree, Parents: parents, Author: author, Message: message, Time: nowMs, Seq: p.Seq})
	if err != nil {
		return "", err
	}
	if err := r.Refs.CAS(branch, expectOld, h); err != nil {
		return "", err
	}
	return h, nil
}

// Commit records p on branch on top of the branch's current head (if any).
// Use Record with an explicit expectOld when the caller saw an older head.
func (r *Repo) Commit(p *Prepared, branch, author, message string, nowMs int64) (Hash, error) {
	head, err := r.Refs.Get(branch)
	if err != nil {
		return "", err
	}
	var parents []Hash
	if head != "" {
		parents = []Hash{head}
	}
	return r.Record(p, branch, head, parents, author, message, nowMs)
}

// LogEntry is one commit with its hash.
type LogEntry struct {
	Hash   Hash `json:"hash"`
	Commit      // embedded: tree, parents, author, message, time, seq
}

// Resolve turns a branch name or a (full) commit hash into a commit hash.
func (r *Repo) Resolve(ref string) (Hash, error) {
	if h := Hash(ref); h.Valid() {
		if _, err := r.Store.GetCommit(h); err != nil {
			return "", fmt.Errorf("commit %s: %w", h.Short(), err)
		}
		return h, nil
	}
	h, err := r.Refs.Get(ref)
	if err != nil {
		return "", err
	}
	if h == "" {
		return "", fmt.Errorf("no such branch or commit %q: %w", ref, ErrNotFound)
	}
	return h, nil
}

type logHeap []LogEntry

func (h logHeap) Len() int { return len(h) }
func (h logHeap) Less(i, j int) bool {
	if h[i].Time != h[j].Time {
		return h[i].Time > h[j].Time
	}
	return h[i].Hash > h[j].Hash
}
func (h logHeap) Swap(i, j int) { h[i], h[j] = h[j], h[i] }
func (h *logHeap) Push(x any)   { *h = append(*h, x.(LogEntry)) }
func (h *logHeap) Pop() any {
	old := *h
	e := old[len(old)-1]
	*h = old[:len(old)-1]
	return e
}

// Log lists commits reachable from start, newest first (merges interleave by
// time). limit <= 0 means all.
func (r *Repo) Log(start Hash, limit int) ([]LogEntry, error) {
	var out []LogEntry
	seen := map[Hash]bool{start: true}
	c, err := r.Store.GetCommit(start)
	if err != nil {
		return nil, err
	}
	pq := &logHeap{{start, c}}
	for pq.Len() > 0 && (limit <= 0 || len(out) < limit) {
		e := heap.Pop(pq).(LogEntry)
		out = append(out, e)
		for _, p := range e.Parents {
			if seen[p] {
				continue
			}
			seen[p] = true
			pc, err := r.Store.GetCommit(p)
			if err != nil {
				return nil, fmt.Errorf("parent of %s: %w", e.Hash.Short(), err)
			}
			heap.Push(pq, LogEntry{p, pc})
		}
	}
	return out, nil
}

// Ancestors returns h and every commit reachable from it.
func (r *Repo) Ancestors(h Hash) (map[Hash]Commit, error) {
	out := map[Hash]Commit{}
	stack := []Hash{h}
	for len(stack) > 0 {
		x := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if _, ok := out[x]; ok {
			continue
		}
		c, err := r.Store.GetCommit(x)
		if err != nil {
			return nil, err
		}
		out[x] = c
		stack = append(stack, c.Parents...)
	}
	return out, nil
}

// Fsck checks that every ref points to a commit whose whole history, trees and
// blobs are present and match their hashes. It returns the number of objects
// walked.
func (r *Repo) Fsck() (int, error) {
	refs, err := r.Refs.List()
	if err != nil {
		return 0, err
	}
	names := make([]string, 0, len(refs))
	for n := range refs {
		names = append(names, n)
	}
	sort.Strings(names)
	checked := map[Hash]bool{}
	for _, n := range names {
		anc, err := r.Ancestors(refs[n])
		if err != nil {
			return len(checked), fmt.Errorf("ref %s: %w", n, err)
		}
		for h, c := range anc {
			checked[h] = true
			t, err := r.Store.GetTree(c.Tree)
			if err != nil {
				return len(checked), fmt.Errorf("commit %s: %w", h.Short(), err)
			}
			checked[c.Tree] = true
			for _, e := range append(append([]Entry{}, t.Cards...), t.Edges...) {
				if _, err := r.Store.GetBlob(e.Hash); err != nil {
					return len(checked), fmt.Errorf("commit %s, %s: %w", h.Short(), e.ID, err)
				}
				checked[e.Hash] = true
			}
		}
	}
	return len(checked), nil
}
