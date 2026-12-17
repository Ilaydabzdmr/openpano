package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"sort"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/pano-playground/server/internal/doc"
	grpcgate "github.com/pano-playground/server/internal/grpc"
	"github.com/pano-playground/server/internal/grpc/pb"
)

func (a *app) printJSON(v any) error {
	return json.NewEncoder(a.out).Encode(v)
}

// ---- watch ----

func (a *app) watch(args []string) error {
	fs := flag.NewFlagSet("watch", flag.ContinueOnError)
	branch := fs.String("branch", "", "branch (default main)")
	since := fs.Uint64("since", 0, "start after this seq (0: from the beginning)")
	count := fs.Int("n", 0, "stop after this many commits (0: until interrupted)")
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return usageError("usage: pano watch <board> [--branch b] [--since n] [-n count]")
	}
	client := pb.NewBoardClient(a.conn)
	last, seen := *since, 0
	for a.ctx.Err() == nil {
		stream, err := client.Subscribe(a.ctx, &pb.SubscribeRequest{Board: pos[0], Branch: *branch, Since: last})
		if err == nil {
			for {
				var u *pb.Update
				if u, err = stream.Recv(); err != nil {
					break
				}
				switch k := u.Kind.(type) {
				case *pb.Update_Snapshot:
					last = k.Snapshot.Seq
					if a.json {
						_ = a.printJSON(map[string]any{"t": "snapshot", "seq": k.Snapshot.Seq, "cards": len(k.Snapshot.Cards), "edges": len(k.Snapshot.Edges)})
					} else {
						fmt.Fprintf(a.out, "snapshot at #%d: %d cards, %d edges\n", k.Snapshot.Seq, len(k.Snapshot.Cards), len(k.Snapshot.Edges))
					}
				case *pb.Update_Commit:
					c := grpcgate.CommitFromPB(k.Commit)
					last = c.Seq
					if a.json {
						_ = a.printJSON(c)
					} else {
						fmt.Fprintln(a.out, describeCommit(c))
					}
					if seen++; *count > 0 && seen >= *count {
						return nil
					}
				}
			}
		}
		if a.ctx.Err() != nil {
			return nil
		}
		// a board or branch that does not exist is final; a broken connection is retried from the last seq
		if c := status.Code(err); c == codes.NotFound || c == codes.InvalidArgument {
			return err
		}
		fmt.Fprintf(a.err, "disconnected (%v), retrying from #%d\n", cleanErr(err), last)
		select {
		case <-time.After(time.Second):
		case <-a.ctx.Done():
		}
	}
	return nil
}

func describeCommit(c doc.Commit) string {
	var parts []string
	for _, o := range c.Ops {
		parts = append(parts, describeOp(o))
	}
	return fmt.Sprintf("#%d %s: %s", c.Seq, c.Client, strings.Join(parts, ", "))
}

func describeOp(o doc.Op) string {
	names := make([]string, 0, len(o.Fields))
	for k := range o.Fields {
		names = append(names, k)
	}
	sort.Strings(names)
	f := ""
	if len(names) > 0 {
		f = " [" + strings.Join(names, ",") + "]"
	}
	switch o.Type {
	case doc.OpCardCreate:
		return "+card " + o.ID + " (" + o.Kind + ")" + f
	case doc.OpCardSet:
		return "~card " + o.ID + f
	case doc.OpCardDelete:
		return "-card " + o.ID
	case doc.OpCardRestore:
		return "^card " + o.ID + f
	case doc.OpEdgeCreate:
		return "+edge " + o.ID + " " + o.From + "->" + o.To + f
	case doc.OpEdgeSet:
		return "~edge " + o.ID + f
	case doc.OpEdgeDelete:
		return "-edge " + o.ID
	case doc.OpEdgeRestore:
		return "^edge " + o.ID + f
	}
	return o.Type + " " + o.ID
}

// ---- submit helper ----

// submitter sends transactions on one Submit stream under a fresh client id.
type submitter struct {
	st     pb.Board_SubmitClient
	client string
	board  string
	branch string
	cs     uint64
	stamp  uint32
	wall   int64
	first  bool
}

func (a *app) newSubmitter(boardID, branch string) (*submitter, error) {
	st, err := pb.NewBoardClient(a.conn).Submit(a.ctx)
	if err != nil {
		return nil, err
	}
	return &submitter{st: st, client: fmt.Sprintf("cli-%08x", rand.Uint32()), board: boardID, branch: branch, first: true, wall: time.Now().UnixMilli()}, nil
}

// fill gives ops without a stamp one of this client's (wall clock, counter).
func (s *submitter) fill(ops []doc.Op) {
	for i := range ops {
		if ops[i].Stamp.IsZero() {
			s.stamp++
			ops[i].Stamp = doc.Stamp{Wall: s.wall, Counter: s.stamp, Client: s.client}
		}
	}
}

// send submits one transaction and waits for its answer.
func (s *submitter) send(ops []doc.Op) (*pb.Result, error) {
	s.fill(ops)
	s.cs++
	m := &pb.Txn{Cs: s.cs, Ops: grpcgate.OpsToPB(ops)}
	if s.first {
		m.Board, m.Branch, m.Client = s.board, s.branch, s.client
		s.first = false
	}
	if err := s.st.Send(m); err != nil {
		if err == io.EOF {
			if _, e := s.st.Recv(); e != nil {
				return nil, e
			}
		}
		return nil, err
	}
	return s.st.Recv()
}

func (s *submitter) close() { _ = s.st.CloseSend() }

// ---- apply ----

type applyFile struct {
	Board  string   `json:"board"`
	Branch string   `json:"branch"`
	Ops    []doc.Op `json:"ops"`
}

func (a *app) apply(args []string) error {
	fs := flag.NewFlagSet("apply", flag.ContinueOnError)
	boardID := fs.String("board", "", "board id (overrides the file)")
	branch := fs.String("branch", "", "branch (overrides the file)")
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return usageError("usage: pano apply [--board id] [--branch b] <op.json>   (file: {\"board\":..,\"ops\":[..]} or a bare ops array; ops without a stamp get one)")
	}
	raw, err := os.ReadFile(pos[0])
	if err != nil {
		return err
	}
	var f applyFile
	if err := json.Unmarshal(raw, &f); err != nil {
		f = applyFile{}
		if err2 := json.Unmarshal(raw, &f.Ops); err2 != nil {
			return fmt.Errorf("%s is neither {\"ops\":[...]} nor an ops array: %v", pos[0], err)
		}
	}
	if *boardID != "" {
		f.Board = *boardID
	}
	if *branch != "" {
		f.Branch = *branch
	}
	if f.Board == "" {
		return usageError("no board: give --board or a \"board\" in the file")
	}
	if len(f.Ops) == 0 {
		return usageError("no ops in " + pos[0])
	}
	s, err := a.newSubmitter(f.Board, f.Branch)
	if err != nil {
		return err
	}
	defer s.close()
	r, err := s.send(f.Ops)
	if err != nil {
		return err
	}
	return a.report(r)
}

func rejectError(rj *pb.Reject) error {
	msg := "rejected: " + rj.Reason
	if rj.Leader != "" {
		msg += " (this is a read replica, writes go to " + rj.Leader + ")"
	}
	return errors.New(msg)
}

// report prints the outcome of one transaction; a rejection is an error (exit 1).
func (a *app) report(r *pb.Result) error {
	if rj := r.GetReject(); rj != nil {
		if a.json {
			_ = a.printJSON(map[string]any{"cs": r.Cs, "reject": map[string]any{"reason": rj.Reason, "leader": rj.Leader}})
		}
		return rejectError(rj)
	}
	ack := r.GetAck()
	if a.json {
		return a.printJSON(map[string]any{"cs": r.Cs, "ack": map[string]any{"seq": ack.Seq, "dup": ack.Dup}})
	}
	if ack.Dup {
		fmt.Fprintln(a.out, "already applied")
	} else {
		fmt.Fprintf(a.out, "ok, board is at #%d\n", ack.Seq)
	}
	return nil
}

// ---- export / import ----

const exportFormat = "pano-export/1"

// exportFile is what `pano export` writes: the visible cards and edges without stamps.
type exportFile struct {
	Format string              `json:"format"`
	Board  string              `json:"board"`
	Seq    uint64              `json:"seq"`
	Cards  map[string]*doc.Obj `json:"cards"`
	Edges  map[string]*doc.Obj `json:"edges"`
}

// fetchState returns the state of a board right now (one snapshot).
func (a *app) fetchState(boardID, branch string) (*doc.State, error) {
	ctx, cancel := contextWithCancel(a)
	defer cancel()
	stream, err := pb.NewBoardClient(a.conn).Subscribe(ctx, &pb.SubscribeRequest{Board: boardID, Branch: branch, Full: true})
	if err != nil {
		return nil, err
	}
	for {
		u, err := stream.Recv()
		if err != nil {
			return nil, err
		}
		if s := u.GetSnapshot(); s != nil {
			return grpcgate.SnapshotFromPB(s), nil
		}
	}
}

func (a *app) export(args []string) error {
	fs := flag.NewFlagSet("export", flag.ContinueOnError)
	branch := fs.String("branch", "", "branch (default main)")
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return usageError("usage: pano export <board> [--branch b] > file")
	}
	st, err := a.fetchState(pos[0], *branch)
	if err != nil {
		return err
	}
	c := st.Content().Visible()
	enc := json.NewEncoder(a.out)
	enc.SetIndent("", "  ")
	return enc.Encode(exportFile{Format: exportFormat, Board: pos[0], Seq: st.Seq, Cards: c.Cards, Edges: c.Edges})
}

const importChunk = 400

func (a *app) importCmd(args []string) error {
	fs := flag.NewFlagSet("import", flag.ContinueOnError)
	branch := fs.String("branch", "", "branch (default main)")
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return usageError("usage: pano import <board> [--branch b] < file")
	}
	var f exportFile
	if err := json.NewDecoder(a.in).Decode(&f); err != nil {
		return fmt.Errorf("cannot read the export: %w", err)
	}
	if f.Format != exportFormat {
		return fmt.Errorf("not a %s file (format %q)", exportFormat, f.Format)
	}
	st, err := a.fetchState(pos[0], *branch)
	if err != nil {
		return err
	}
	s, err := a.newSubmitter(pos[0], *branch)
	if err != nil {
		return err
	}
	defer s.close()

	ops, skipped := planImport(&f, st)
	txns := 0
	for i := 0; i < len(ops); i += importChunk {
		end := min(i+importChunk, len(ops))
		r, err := s.send(ops[i:end])
		if err != nil {
			return err
		}
		if rj := r.GetReject(); rj != nil {
			return fmt.Errorf("transaction %d: %w (%d of %d ops were applied before it)", txns+1, rejectError(rj), i, len(ops))
		}
		txns++
	}
	if a.json {
		return a.printJSON(map[string]any{"ops": len(ops), "transactions": txns, "skipped": skipped})
	}
	fmt.Fprintf(a.out, "imported %d ops in %d transactions", len(ops), txns)
	if skipped > 0 {
		fmt.Fprintf(a.out, ", skipped %d (deleted on the board, or an edge end is missing)", skipped)
	}
	fmt.Fprintln(a.out)
	return nil
}

// planImport turns an export into ops against the current state: cards and
// edges that exist are updated (last writer wins with the import's stamps),
// the others are created. Cards come before edges so every edge end exists.
func planImport(f *exportFile, st *doc.State) (ops []doc.Op, skipped int) {
	ids := func(m map[string]*doc.Obj) []string {
		out := make([]string, 0, len(m))
		for id := range m {
			out = append(out, id)
		}
		sort.Strings(out)
		return out
	}
	alive := map[string]bool{}
	for id, c := range st.Cards {
		alive[id] = c.Deleted == nil
	}
	for _, id := range ids(f.Cards) {
		o := f.Cards[id]
		switch ex := st.Cards[id]; {
		case ex == nil:
			ops = append(ops, doc.Op{Type: doc.OpCardCreate, ID: id, Kind: o.Kind, Fields: o.Fields})
			alive[id] = true
		case ex.Deleted != nil:
			skipped++
		case len(o.Fields) > 0:
			ops = append(ops, doc.Op{Type: doc.OpCardSet, ID: id, Fields: o.Fields})
		}
	}
	for _, id := range ids(f.Edges) {
		o := f.Edges[id]
		switch ex := st.Edges[id]; {
		case ex == nil:
			if !alive[o.From] || !alive[o.To] {
				skipped++
				continue
			}
			ops = append(ops, doc.Op{Type: doc.OpEdgeCreate, ID: id, From: o.From, To: o.To, Fields: o.Fields})
		case ex.Deleted != nil:
			skipped++
		case len(o.Fields) > 0:
			ops = append(ops, doc.Op{Type: doc.OpEdgeSet, ID: id, Fields: o.Fields})
		}
	}
	return ops, skipped
}

// ---- version commands ----

func entryJSON(e *pb.LogEntry) map[string]any {
	return map[string]any{"hash": e.Hash, "tree": e.Tree, "parents": e.Parents, "author": e.Author, "message": e.Message, "time": e.Time, "seq": e.Seq}
}

func short(h string) string {
	if len(h) > 12 {
		return h[:12]
	}
	return h
}

func printEntry(w io.Writer, e *pb.LogEntry) {
	t := time.UnixMilli(e.Time).Format("2006-01-02 15:04")
	fmt.Fprintf(w, "%s  %s  %-12s #%-5d %s\n", short(e.Hash), t, e.Author, e.Seq, e.Message)
}

func (a *app) version() pb.VersionClient { return pb.NewVersionClient(a.conn) }

func (a *app) log(args []string) error {
	fs := flag.NewFlagSet("log", flag.ContinueOnError)
	ref := fs.String("ref", "", "branch or commit (default main)")
	n := fs.Int("n", 20, "how many entries")
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return usageError("usage: pano log <board> [--ref r] [-n limit]")
	}
	rep, err := a.version().Log(a.ctx, &pb.LogRequest{Board: pos[0], Ref: *ref, Limit: int32(*n)})
	if err != nil {
		return err
	}
	if a.json {
		out := []map[string]any{}
		for _, e := range rep.Entries {
			out = append(out, entryJSON(e))
		}
		return a.printJSON(out)
	}
	if len(rep.Entries) == 0 {
		fmt.Fprintln(a.out, "no versions yet")
	}
	for _, e := range rep.Entries {
		printEntry(a.out, e)
	}
	return nil
}

func (a *app) commit(args []string) error {
	fs := flag.NewFlagSet("commit", flag.ContinueOnError)
	msg := fs.String("m", "", "message")
	branch := fs.String("branch", "", "branch (default main)")
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return usageError("usage: pano commit <board> [-m message] [--branch b]")
	}
	e, err := a.version().Commit(a.ctx, &pb.CommitRequest{Board: pos[0], Branch: *branch, Author: a.author, Message: *msg})
	if err != nil {
		return err
	}
	if a.json {
		return a.printJSON(entryJSON(e))
	}
	printEntry(a.out, e)
	return nil
}

func (a *app) revert(args []string) error {
	fs := flag.NewFlagSet("revert", flag.ContinueOnError)
	msg := fs.String("m", "", "message")
	branch := fs.String("branch", "", "branch (default main)")
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 2 {
		return usageError("usage: pano revert <board> <commit|branch> [-m message] [--branch b]")
	}
	r, err := a.version().Revert(a.ctx, &pb.RevertRequest{Board: pos[0], Branch: *branch, To: pos[1], Author: a.author, Message: *msg})
	if err != nil {
		return err
	}
	if a.json {
		return a.printJSON(map[string]any{"commit": entryJSON(r.Commit), "ops": r.Ops, "seq": r.Seq})
	}
	fmt.Fprintf(a.out, "reverted: %d ops, board at #%d\n", r.Ops, r.Seq)
	printEntry(a.out, r.Commit)
	return nil
}
