package grpcgate

import (
	"context"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/doc"
	"github.com/pano-playground/server/internal/grpc/pb"
	"github.com/pano-playground/server/internal/vcs"
)

// The unary version RPCs call vcs.Service exactly as the ws "vc" command does.

// vcErr maps a version error code (the same codes ws sends) to a gRPC status.
func vcErr(err error) error {
	if err == nil {
		return nil
	}
	e := vcs.AsError(err)
	c := codes.Internal
	switch e.Code {
	case "bad_request":
		c = codes.InvalidArgument
	case "not_found":
		c = codes.NotFound
	case "ref_moved", "conflict":
		c = codes.FailedPrecondition
	case "unsupported":
		c = codes.Unimplemented
	}
	return status.Error(c, e.Msg)
}

func (s *Server) svc() (*vcs.Service, error) {
	if s.Svc == nil {
		return nil, status.Error(codes.Unimplemented, "version control is not enabled on this server")
	}
	return s.Svc, nil
}

func entryToPB(e *vcs.LogEntry) *pb.LogEntry {
	if e == nil {
		return nil
	}
	ps := make([]string, len(e.Parents))
	for i, p := range e.Parents {
		ps[i] = string(p)
	}
	return &pb.LogEntry{Hash: string(e.Hash), Tree: string(e.Tree), Parents: ps, Author: e.Author, Message: e.Message, Time: e.Time, Seq: e.Seq}
}

func (s *Server) Commit(ctx context.Context, r *pb.CommitRequest) (*pb.LogEntry, error) {
	if err := s.authorize(ctx, r.GetBoard(), false); err != nil {
		return nil, err
	}
	svc, err := s.svc()
	if err != nil {
		return nil, err
	}
	e, err := svc.Commit(r.GetBoard(), r.GetBranch(), r.GetAuthor(), r.GetMessage(), r.GetExpect())
	if err != nil {
		return nil, vcErr(err)
	}
	return entryToPB(e), nil
}

func (s *Server) Log(ctx context.Context, r *pb.LogRequest) (*pb.LogReply, error) {
	if err := s.authorize(ctx, r.GetBoard(), false); err != nil {
		return nil, err
	}
	svc, err := s.svc()
	if err != nil {
		return nil, err
	}
	ref := r.GetRef()
	if ref == "" {
		ref = vcs.MainBranch
	}
	es, err := svc.Log(r.GetBoard(), ref, vcs.ClampLimit(int(r.GetLimit())))
	if err != nil {
		return nil, vcErr(err)
	}
	out := &pb.LogReply{}
	for i := range es {
		out.Entries = append(out.Entries, entryToPB(&es[i]))
	}
	return out, nil
}

func (s *Server) Diff(ctx context.Context, r *pb.DiffRequest) (*pb.DiffReply, error) {
	if err := s.authorize(ctx, r.GetBoard(), false); err != nil {
		return nil, err
	}
	svc, err := s.svc()
	if err != nil {
		return nil, err
	}
	cs, err := svc.Diff(r.GetBoard(), r.GetBranch(), r.GetFrom(), r.GetTo())
	if err != nil {
		return nil, vcErr(err)
	}
	out := &pb.DiffReply{}
	for _, c := range cs {
		ch := &pb.Change{Kind: c.Kind, Id: c.ID, Type: c.Type}
		for _, f := range c.Fields {
			ch.Fields = append(ch.Fields, &pb.FieldChange{Name: f.Name, Old: f.Old, New: f.New})
		}
		out.Changes = append(out.Changes, ch)
	}
	return out, nil
}

func (s *Server) Revert(ctx context.Context, r *pb.RevertRequest) (*pb.RevertReply, error) {
	if err := s.authorize(ctx, r.GetBoard(), false); err != nil {
		return nil, err
	}
	svc, err := s.svc()
	if err != nil {
		return nil, err
	}
	res, err := svc.Revert(r.GetBoard(), r.GetBranch(), r.GetTo(), r.GetAuthor(), r.GetMessage())
	if err != nil {
		return nil, vcErr(err)
	}
	return &pb.RevertReply{Commit: entryToPB(res.Commit), Ops: int32(res.Ops), Seq: res.Seq}, nil
}

func (s *Server) CreateBranch(ctx context.Context, r *pb.CreateBranchRequest) (*pb.BranchInfo, error) {
	if err := s.authorize(ctx, r.GetBoard(), false); err != nil {
		return nil, err
	}
	svc, err := s.svc()
	if err != nil {
		return nil, err
	}
	b, err := svc.CreateBranch(r.GetBoard(), r.GetName(), r.GetFrom(), r.GetAuthor())
	if err != nil {
		return nil, vcErr(err)
	}
	return &pb.BranchInfo{Name: b.Name, Head: string(b.Head)}, nil
}

func (s *Server) ListBranches(ctx context.Context, r *pb.ListBranchesRequest) (*pb.ListBranchesReply, error) {
	if err := s.authorize(ctx, r.GetBoard(), false); err != nil {
		return nil, err
	}
	svc, err := s.svc()
	if err != nil {
		return nil, err
	}
	bs, err := svc.Branches(r.GetBoard())
	if err != nil {
		return nil, vcErr(err)
	}
	out := &pb.ListBranchesReply{}
	for _, b := range bs {
		out.Branches = append(out.Branches, &pb.BranchInfo{Name: b.Name, Head: string(b.Head)})
	}
	return out, nil
}

func conflictToPB(c doc.Conflict) *pb.Conflict {
	return &pb.Conflict{Kind: c.Kind, Id: c.ID, Field: c.Field, Base: c.Base, Ours: c.Ours, Theirs: c.Theirs, Resolved: c.Resolved}
}

func (s *Server) Merge(ctx context.Context, r *pb.MergeRequest) (*pb.MergeReply, error) {
	if err := s.authorize(ctx, r.GetBoard(), false); err != nil {
		return nil, err
	}
	svc, err := s.svc()
	if err != nil {
		return nil, err
	}
	var picks []doc.Pick
	for _, p := range r.GetPicks() {
		picks = append(picks, doc.Pick{Kind: p.GetKind(), ID: p.GetId(), Field: p.GetField(), Side: p.GetSide()})
	}
	res, err := svc.MergeWith(r.GetBoard(), r.GetInto(), r.GetFrom(), vcs.MergeOptions{Strategy: r.GetStrategy(), Picks: picks, Author: r.GetAuthor(), Message: r.GetMessage()})
	if err != nil {
		return nil, vcErr(err)
	}
	out := &pb.MergeReply{Merged: res.Merged, UpToDate: res.UpToDate, Commit: entryToPB(res.Commit), Ops: int32(res.Ops), Base: string(res.Base)}
	for _, c := range res.Conflicts {
		out.Conflicts = append(out.Conflicts, conflictToPB(c))
	}
	return out, nil
}

// VersionEventToPB and VersionEventFromPB convert a history event (also used by the replica follower).
func VersionEventToPB(e board.VersionEvent) *pb.VersionEvent {
	return &pb.VersionEvent{Board: e.Board, Kind: e.Kind, Branch: e.Branch, Head: e.Head, Author: e.Author, Message: e.Message, Time: e.Time}
}

func VersionEventFromPB(e *pb.VersionEvent) board.VersionEvent {
	return board.VersionEvent{Board: e.GetBoard(), Kind: e.GetKind(), Branch: e.GetBranch(), Head: e.GetHead(), Author: e.GetAuthor(), Message: e.GetMessage(), Time: e.GetTime()}
}

// Watch streams the history events of one board until the caller leaves.
// It works on a replica too: the follower feeds the replica's hub.
func (s *Server) Watch(r *pb.WatchRequest, stream pb.Board_WatchServer) error {
	if !board.ValidID(r.GetBoard()) {
		return status.Error(codes.InvalidArgument, "bad board id")
	}
	ctx, release, err := s.hold(stream.Context(), r.GetBoard(), false)
	if err != nil {
		return err
	}
	defer release()
	ch, cancel := s.Hub.WatchVersions(r.GetBoard())
	defer cancel()
	for {
		select {
		case ev := <-ch:
			if err := stream.Send(VersionEventToPB(ev)); err != nil {
				return err
			}
		case <-ctx.Done():
			return nil
		}
	}
}
