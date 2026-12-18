// Package grpcgate is the gRPC front door, next to internal/ws. Like ws it
// holds no board state and decides nothing: every transaction goes through
// board.Board (the same validation, the same single writer) and every
// outgoing message is what the board pushed to a board.Client, renamed to
// protobuf. The version commands call vcs.Service, the same as ws does.
//
// Every call needs "authorization: Bearer <personal token>" metadata and the
// same board access the web door enforces (see docs/mimari.md, section 14).
package grpcgate

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/pano-playground/server/internal/auth"
	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/doc"
	"github.com/pano-playground/server/internal/grpc/pb"
	"github.com/pano-playground/server/internal/vcs"
)

const (
	sendBuffer   = 512 // same as the WebSocket door: a subscriber further behind than this is cut off
	maxTxnBytes  = 1 << 20
	drainTimeout = 10 * time.Second // how long Submit waits for outstanding answers after the caller closed its side
)

// Server implements pb.BoardServer and pb.VersionServer.
type Server struct {
	pb.UnimplementedBoardServer
	pb.UnimplementedVersionServer

	Hub     *board.Hub
	Svc     *vcs.Service // nil: version RPCs answer UNIMPLEMENTED
	Logger  *slog.Logger
	Recheck time.Duration // how often streams re-check access (default 5s)
	Auth    *auth.Auth    // nil: no accounts, everything open (unit tests only)

	// SendBuffer is how many messages a subscriber may fall behind before it
	// is cut off (default 512, same as the WebSocket door).
	SendBuffer int

	n atomic.Uint64 // numbers anonymous subscribers
}

// Register adds both services to g. Use NewGRPC for a server with sane limits.
func (s *Server) Register(g *grpc.Server) {
	pb.RegisterBoardServer(g, s)
	pb.RegisterVersionServer(g, s)
}

// NewGRPC returns a grpc.Server with the pano services registered.
func NewGRPC(s *Server, opts ...grpc.ServerOption) *grpc.Server {
	opts = append([]grpc.ServerOption{grpc.MaxRecvMsgSize(maxTxnBytes + 4096)}, opts...)
	if s.Auth != nil {
		opts = append(opts, grpc.ChainUnaryInterceptor(s.unaryAuth), grpc.ChainStreamInterceptor(s.streamAuth))
	}
	g := grpc.NewServer(opts...)
	s.Register(g)
	return g
}

func (s *Server) buf() int {
	if s.SendBuffer > 0 {
		return s.SendBuffer
	}
	return sendBuffer
}

func (s *Server) log() *slog.Logger {
	if s.Logger == nil {
		return slog.Default()
	}
	return s.Logger
}

func (s *Server) open(boardID, branch string) (*board.Board, error) {
	if branch == "" {
		branch = vcs.MainBranch
	}
	bd, err := s.Hub.GetBranch(boardID, branch)
	switch {
	case err == nil:
		return bd, nil
	case errors.Is(err, board.ErrNoBranch):
		return nil, status.Error(codes.NotFound, err.Error())
	default:
		return nil, status.Error(codes.InvalidArgument, err.Error())
	}
}

// frame is the part of a board message the gRPC door needs.
type frame struct {
	T       string       `json:"t"`
	Mode    string       `json:"mode"`
	Seq     uint64       `json:"seq"`
	State   *doc.State   `json:"state"`
	Commits []doc.Commit `json:"commits"`
	Commit  *doc.Commit  `json:"commit"`
	CS      uint64       `json:"cs"`
	Dup     bool         `json:"dup"`
	Reason  string       `json:"reason"`
	Leader  string       `json:"leader"`
}

var errCutOff = status.Error(codes.Unavailable, "subscriber too slow, cut off: subscribe again with the last seq you saw")

// Subscribe implements pb.BoardServer.
func (s *Server) Subscribe(req *pb.SubscribeRequest, stream grpc.ServerStreamingServer[pb.Update]) error {
	ctx, release, err := s.hold(stream.Context(), req.GetBoard(), false)
	if err != nil {
		return err
	}
	defer release()
	bd, err := s.open(req.GetBoard(), req.GetBranch())
	if err != nil {
		return err
	}
	cl := board.NewClient(fmt.Sprintf("grpc-sub-%d", s.n.Add(1)), "grpc", s.buf())
	cl.Hidden = true
	since := int64(req.GetSince())
	if req.GetFull() || req.GetSince() > uint64(1<<62) {
		since = -1 // -1 means "no history": the board answers with a snapshot
	}
	bd.Join(cl, since)
	defer bd.Leave(cl)
	for {
		select {
		case raw, ok := <-cl.Send:
			if !ok {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				return errCutOff
			}
			var f frame
			if err := json.Unmarshal(raw, &f); err != nil {
				return status.Error(codes.Internal, "bad board message")
			}
			switch f.T {
			case "sync":
				if f.Mode == "snapshot" && f.State != nil {
					if err := stream.Send(&pb.Update{Kind: &pb.Update_Snapshot{Snapshot: SnapshotToPB(f.State)}}); err != nil {
						return err
					}
				}
				for _, c := range f.Commits {
					if err := stream.Send(&pb.Update{Kind: &pb.Update_Commit{Commit: CommitToPB(c)}}); err != nil {
						return err
					}
				}
				if err := stream.Send(&pb.Update{Kind: &pb.Update_Synced{Synced: &pb.Synced{Seq: f.Seq}}}); err != nil {
					return err
				}
			case "commit":
				if f.Commit != nil {
					if err := stream.Send(&pb.Update{Kind: &pb.Update_Commit{Commit: CommitToPB(*f.Commit)}}); err != nil {
						return err
					}
				}
			}
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// Submit implements pb.BoardServer.
func (s *Server) Submit(stream grpc.BidiStreamingServer[pb.Txn, pb.Result]) error {
	first, err := stream.Recv()
	if err == io.EOF {
		return nil
	}
	if err != nil {
		return err
	}
	if !board.ValidID(first.GetClient()) {
		return status.Error(codes.InvalidArgument, "first message needs a valid client id")
	}
	// Submit is the one call that may bring a board into being; its caller then owns it.
	ctx, release, err := s.hold(stream.Context(), first.GetBoard(), first.GetBranch() == "" || first.GetBranch() == vcs.MainBranch)
	if err != nil {
		return err
	}
	defer release()
	bd, err := s.open(first.GetBoard(), first.GetBranch())
	if err != nil {
		return err
	}
	cl := board.NewClient(first.GetClient(), "grpc", s.buf())
	cl.Hidden, cl.SkipSync = true, true
	bd.Join(cl, -1)
	defer bd.Leave(cl)

	var (
		mu      sync.Mutex
		pending = map[uint64]bool{}
		wake    = make(chan struct{}, 1)
	)
	settle := func(cs uint64) bool {
		mu.Lock()
		defer mu.Unlock()
		if !pending[cs] {
			return false
		}
		delete(pending, cs)
		select {
		case wake <- struct{}{}:
		default:
		}
		return true
	}
	count := func() int { mu.Lock(); defer mu.Unlock(); return len(pending) }

	// Writer: turn the board's answers into Results. Only this goroutine sends.
	werr := make(chan error, 1)
	go func() {
		for {
			select {
			case raw, ok := <-cl.Send:
				if !ok {
					werr <- errCutOff
					return
				}
				var f frame
				if json.Unmarshal(raw, &f) != nil {
					continue
				}
				var res *pb.Result
				switch f.T {
				case "commit":
					if f.Commit != nil && f.Commit.Client == cl.ID && settle(f.Commit.CS) {
						res = &pb.Result{Cs: f.Commit.CS, Outcome: &pb.Result_Ack{Ack: &pb.Ack{Seq: f.Commit.Seq}}}
					}
				case "ack":
					if settle(f.CS) {
						res = &pb.Result{Cs: f.CS, Outcome: &pb.Result_Ack{Ack: &pb.Ack{Dup: f.Dup}}}
					}
				case "reject":
					if settle(f.CS) {
						res = &pb.Result{Cs: f.CS, Outcome: &pb.Result_Reject{Reject: &pb.Reject{Reason: f.Reason, Leader: f.Leader}}}
					}
				}
				if res != nil {
					if err := stream.Send(res); err != nil {
						werr <- err
						return
					}
				}
			case <-ctx.Done():
				werr <- ctx.Err()
				return
			}
		}
	}()

	// Reader: the first message is also a transaction if it carries one.
	recv := make(chan *pb.Txn)
	rerr := make(chan error, 1)
	go func() {
		m := first
		for {
			if len(m.GetOps()) > 0 || m.GetCs() != 0 {
				select {
				case recv <- m:
				case <-ctx.Done():
					return
				}
			}
			var err error
			if m, err = stream.Recv(); err != nil {
				rerr <- err
				return
			}
		}
	}()

	for {
		select {
		case m := <-recv:
			if m.GetCs() == 0 {
				return status.Error(codes.InvalidArgument, "cs must be > 0")
			}
			if err := s.allowOps(ctx, len(m.Ops)); err != nil {
				return err
			}
			mu.Lock()
			pending[m.Cs] = true
			mu.Unlock()
			bd.Submit(cl, m.Cs, OpsFromPB(m.Ops))
		case err := <-rerr:
			if err != io.EOF {
				return err
			}
			// caller is done sending: wait for the answers still owed, then end
			deadline := time.After(drainTimeout)
			for count() > 0 {
				select {
				case <-wake:
				case <-deadline:
					return status.Error(codes.DeadlineExceeded, "board did not answer in time")
				case err := <-werr:
					return err
				}
			}
			return nil
		case err := <-werr:
			return err
		}
	}
}
