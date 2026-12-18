package vcs

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/doc"
	"github.com/pano-playground/server/internal/wal"
)

// BranchInfo is one entry of the branch list.
type BranchInfo struct {
	Name string `json:"name"`
	Head Hash   `json:"head"` // empty when the branch has no commit yet
}

// Branches lists the branches of a board, main first.
func (s *Service) Branches(boardID string) ([]BranchInfo, error) {
	repo, err := s.Repo(boardID)
	if err != nil {
		return nil, err
	}
	refs, err := repo.Refs.List()
	if err != nil {
		return nil, err
	}
	if _, ok := refs[MainBranch]; !ok {
		refs[MainBranch] = ""
	}
	out := make([]BranchInfo, 0, len(refs))
	for n, h := range refs {
		out = append(out, BranchInfo{n, h})
	}
	sort.Slice(out, func(i, j int) bool {
		if (out[i].Name == MainBranch) != (out[j].Name == MainBranch) {
			return out[i].Name == MainBranch
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

// CreateBranch opens a new live board named name. from is either a branch
// name ("" means main) or a commit hash:
//
//   - from is a commit hash: the branch starts exactly at that commit and its
//     head is that commit.
//   - from is a branch name (or empty, meaning "main"): the branch starts from
//     the LIVE state of that branch. That state is recorded as a commit on the
//     NEW branch (parent: the source head); the source ref does not move.
//
// The new live board gets its own actor and WAL; it shares nothing with the
// source afterwards. Order is crash safe: the board directory is built in a
// temp dir and renamed, and the ref is created last. A directory without a
// ref is the leftover of a crash and is rebuilt.
func (s *Service) CreateBranch(boardID, name, from, author string) (*BranchInfo, error) {
	if name == MainBranch || !ValidRefName(name) || !board.ValidID(name) {
		return nil, bad("bad branch name %q", name)
	}
	repo, err := s.Repo(boardID)
	if err != nil {
		return nil, err
	}
	s.branchMu.Lock()
	defer s.branchMu.Unlock()
	if h, err := repo.Refs.Get(name); err != nil {
		return nil, err
	} else if h != "" {
		return nil, &Error{"conflict", fmt.Sprintf("branch %q already exists", name)}
	}

	var head Hash
	var st *doc.State
	if Hash(from).Valid() {
		head, err = repo.Resolve(from)
		if err != nil {
			return nil, err
		}
		c, err := repo.Store.GetCommit(head)
		if err != nil {
			return nil, err
		}
		if st, err = repo.Store.LoadState(c.Tree); err != nil {
			return nil, err
		}
	} else {
		if from == "" {
			from = MainBranch
		}
		src, err := s.live(boardID, from)
		if err != nil {
			return nil, err
		}
		p, err := prepareLive(src)
		if err != nil {
			return nil, err
		}
		srcHead, err := repo.Refs.Get(from)
		if err != nil {
			return nil, err
		}
		var parents []Hash
		if srcHead != "" {
			parents = []Hash{srcHead}
		}
		// Write the commit objects without touching any ref; the ref comes last.
		if _, _, err := repo.Store.WriteObjects(p); err != nil {
			return nil, err
		}
		if st, err = repo.Store.LoadState(p.Tree); err != nil {
			return nil, err
		}
		head, err = repo.Store.PutCommit(Commit{Tree: p.Tree, Parents: parents, Author: cleanAuthor(author),
			Message: cleanMessage("", "Branch "+name+" from "+from), Time: s.Now().UnixMilli(), Seq: p.Seq})
		if err != nil {
			return nil, err
		}
	}

	if err := s.seedBranchDir(boardID, name, st); err != nil {
		return nil, err
	}
	if err := repo.Refs.CAS(name, "", head); err != nil {
		return nil, err
	}
	s.Hub.PublishVersion(board.VersionEvent{Board: boardID, Kind: board.EvBranch, Branch: name, Head: string(head), Author: cleanAuthor(author), Time: s.Now().UnixMilli()})
	return &BranchInfo{name, head}, nil
}

// seedBranchDir builds <board>/branches/<name> holding st as a snapshot.
func (s *Service) seedBranchDir(boardID, name string, st *doc.State) error {
	final := board.BranchDir(s.Hub.Dir(), boardID, name)
	parent := filepath.Dir(final)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return err
	}
	if _, err := os.Stat(final); err == nil {
		// leftover of a crash (the ref does not exist, checked by the caller)
		if err := os.RemoveAll(final); err != nil {
			return err
		}
	}
	tmp, err := os.MkdirTemp(parent, ".tmp-"+name+"-")
	if err != nil {
		return err
	}
	w, _, err := wal.Open(tmp, wal.Options{NoSync: s.NoSync})
	if err != nil {
		os.RemoveAll(tmp)
		return err
	}
	err = w.Snapshot(st)
	w.Close()
	if err != nil {
		os.RemoveAll(tmp)
		return err
	}
	if err := os.Rename(tmp, final); err != nil {
		os.RemoveAll(tmp)
		return err
	}
	if s.NoSync {
		return nil
	}
	return syncDir(parent)
}

// MergeResult tells what a merge did.
type MergeResult struct {
	Merged    bool           `json:"merged"`              // a merge commit was made
	UpToDate  bool           `json:"upToDate,omitempty"`  // from was already part of into
	Conflicts []doc.Conflict `json:"conflicts,omitempty"` // when unresolved ones remain, nothing was applied
	Commit    *LogEntry      `json:"commit,omitempty"`
	Ops       int            `json:"ops"`
	Base      Hash           `json:"base,omitempty"`
}

// mergeBase picks the latest common ancestor of two commits (by commit time).
// With criss-cross histories there can be several; this takes the newest.
func (r *Repo) mergeBase(a, b Hash) (Hash, error) {
	aa, err := r.Ancestors(a)
	if err != nil {
		return "", err
	}
	bb, err := r.Ancestors(b)
	if err != nil {
		return "", err
	}
	// Keep only the maximal common ancestors: drop every common commit that is
	// an ancestor of another common commit. Then take the newest of those.
	common := map[Hash]Commit{}
	for h, c := range aa {
		if _, ok := bb[h]; ok {
			common[h] = c
		}
	}
	for h := range common {
		if _, still := common[h]; !still {
			continue
		}
		anc, err := r.Ancestors(h)
		if err != nil {
			return "", err
		}
		for x := range anc {
			if x != h {
				delete(common, x)
			}
		}
	}
	var best Hash
	var bestC Commit
	for h, c := range common {
		if best == "" || c.Time > bestC.Time || (c.Time == bestC.Time && h > best) {
			best, bestC = h, c
		}
	}
	return best, nil
}

// Merge brings the committed head of branch from into the live board of
// branch into. Both heads must exist. The merge is field level three-way
// against the latest common ancestor. strategy decides conflicts: "" (report
// them and apply nothing), "ours", "theirs" or "lww" (newest write wins).
// The result is one transaction on the live board and a commit with two
// parents; the ref moves by CAS.
func (s *Service) Merge(boardID, into, from, strategy, author, message string) (*MergeResult, error) {
	return s.MergeWith(boardID, into, from, MergeOptions{Strategy: strategy, Author: author, Message: message})
}

// MergeOptions are the optional parts of a merge. Picks are the user's
// answers to conflicts the first call reported; they win over Strategy.
type MergeOptions struct {
	Strategy string
	Picks    []doc.Pick
	Author   string
	Message  string
}

// MergeWith is Merge with per-conflict picks: call Merge (or MergeWith with no
// strategy) first, show the conflicts, then call MergeWith again with a pick
// for each. Nothing is applied until every conflict has an answer.
func (s *Service) MergeWith(boardID, into, from string, o MergeOptions) (*MergeResult, error) {
	strategy, author, message := o.Strategy, o.Author, o.Message
	for _, p := range o.Picks {
		if p.Side != "ours" && p.Side != "theirs" {
			return nil, bad("pick for %s %s: side must be ours or theirs", p.Kind, p.ID)
		}
	}
	if into == "" {
		into = MainBranch
	}
	switch strategy {
	case doc.StrategyNone, doc.StrategyOurs, doc.StrategyTheirs, doc.StrategyLWW:
	default:
		return nil, bad("unknown merge strategy %q", strategy)
	}
	if from == "" || from == into {
		return nil, bad("merge needs a different branch to take from")
	}
	repo, err := s.Repo(boardID)
	if err != nil {
		return nil, err
	}
	ours, err := repo.Refs.Get(into)
	if err != nil {
		return nil, err
	}
	theirs, err := repo.Refs.Get(from)
	if err != nil {
		return nil, err
	}
	if ours == "" || theirs == "" {
		return nil, bad("both branches need at least one commit to merge")
	}
	baseH, err := repo.mergeBase(ours, theirs)
	if err != nil {
		return nil, err
	}
	if baseH == theirs {
		return &MergeResult{UpToDate: true, Base: baseH}, nil
	}
	base := doc.NewState()
	if baseH != "" {
		if base, err = repo.stateOf(string(baseH)); err != nil {
			return nil, err
		}
	}
	tstate, err := repo.stateOf(string(theirs))
	if err != nil {
		return nil, err
	}
	bd, err := s.live(boardID, into)
	if err != nil {
		return nil, err
	}
	res := &MergeResult{Base: baseH}
	var prep *Prepared
	var prepErr error
	er, err := bd.Exec(func(st *doc.State, stamp doc.Stamp) ([]doc.Op, error) {
		merged, cs := doc.Merge3Picks(base, st, tstate, strategy, o.Picks)
		res.Conflicts = cs
		if doc.Unresolved(cs) > 0 {
			return nil, nil
		}
		return doc.Reconcile(st, merged, stamp), nil
	}, func(st *doc.State) { prep, prepErr = Prepare(st) })
	if err != nil {
		return nil, err
	}
	if doc.Unresolved(res.Conflicts) > 0 {
		return res, nil
	}
	res.Ops = er.Ops
	if prepErr != nil || prep == nil {
		// nothing applied (no ops): the live state is what it was, prepare it now
		if prep, err = prepareLive(bd); err != nil {
			return nil, err
		}
	}
	msg := cleanMessage(message, fmt.Sprintf("Merge %s into %s", from, into))
	h, err := repo.Record(prep, into, ours, []Hash{ours, theirs}, cleanAuthor(author), msg, s.Now().UnixMilli())
	if err != nil {
		if errors.Is(err, ErrRefMoved) {
			return nil, fmt.Errorf("merge applied to the board, but %w", err)
		}
		return nil, err
	}
	c, err := repo.Store.GetCommit(h)
	s.announce(boardID, board.EvMerge, into, h, c, err)
	res.Merged, res.Commit = true, &LogEntry{h, c}
	return res, err
}
