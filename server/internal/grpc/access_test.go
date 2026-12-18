package grpcgate

import (
	"context"
	"net"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"

	"github.com/pano-playground/server/internal/auth"
	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/grpc/pb"
	"github.com/pano-playground/server/internal/vcs"
)

func init() { auth.Params = auth.Argon2Params{Time: 1, MemoryK: 64, Threads: 1} }

type authEnv struct {
	a      *auth.Auth
	srv    *Server
	tokens map[string]string
	dial   func(token string) (pb.BoardClient, pb.VersionClient)
}

func startAuth(t *testing.T, mod func(*auth.Config)) *authEnv {
	t.Helper()
	dir := t.TempDir()
	hub := board.NewHub(board.Config{Dir: dir, NoSync: true, Caps: []string{"vc"}, Log: quiet()})
	t.Cleanup(hub.Close)
	cfg := auth.Config{Dir: dir, Limits: auth.DefaultLimits()}
	if mod != nil {
		mod(&cfg)
	}
	a, err := auth.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	lis := bufconn.Listen(1 << 20)
	srv := &Server{Hub: hub, Svc: vcs.NewService(hub, true), Logger: quiet(), Auth: a}
	g := NewGRPC(srv)
	go g.Serve(lis)
	t.Cleanup(g.Stop)
	e := &authEnv{a: a, srv: srv, tokens: map[string]string{}}
	for i, n := range []string{"Root", "Ayla", "Berk"} {
		u, err := a.Store.CreateUser(n, "password-"+n, i == 0, false)
		if err != nil {
			t.Fatal(err)
		}
		e.tokens[n], _, _ = a.Store.NewToken(u.ID, "t")
	}
	e.dial = func(token string) (pb.BoardClient, pb.VersionClient) {
		opts := []grpc.DialOption{
			grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) { return lis.DialContext(ctx) }),
			grpc.WithTransportCredentials(insecure.NewCredentials()),
		}
		if token != "" {
			opts = append(opts, grpc.WithPerRPCCredentials(BearerToken(token, false)))
		}
		c, err := grpc.NewClient("passthrough:///bufnet", opts...)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		return pb.NewBoardClient(c), pb.NewVersionClient(c)
	}
	return e
}

func code(err error) codes.Code { return status.Code(err) }

func firstRecv(t *testing.T, s grpc.ClientStream, msg any) error {
	t.Helper()
	return s.RecvMsg(msg)
}

func TestGRPCEveryCallNeedsAnAccount(t *testing.T) {
	e := startAuth(t, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	bc, vc := e.dial("")
	s, err := bc.Subscribe(ctx, &pb.SubscribeRequest{Board: "room"})
	if err == nil {
		err = firstRecv(t, s, &pb.Update{})
	}
	if code(err) != codes.Unauthenticated {
		t.Fatalf("subscribe: %v", err)
	}
	if _, err := vc.Log(ctx, &pb.LogRequest{Board: "room"}); code(err) != codes.Unauthenticated {
		t.Fatalf("log: %v", err)
	}
	// a wrong token is not the same as no token, but fails the same way
	bc2, _ := e.dial("pano_wrong")
	s, _ = bc2.Subscribe(ctx, &pb.SubscribeRequest{Board: "room"})
	if code(firstRecv(t, s, &pb.Update{})) != codes.Unauthenticated {
		t.Fatal("wrong token accepted")
	}
}

func TestGRPCOwnerStrangerAndMember(t *testing.T) {
	e := startAuth(t, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	ayla, avc := e.dial(e.tokens["Ayla"])
	berk, bvc := e.dial(e.tokens["Berk"])

	// Ayla's first Submit makes the board hers
	st, err := ayla.Submit(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Send(&pb.Txn{Board: "room", Client: "ayla-cli", Cs: 1, Ops: []*pb.Op{createCard("ayla-cli", "c1", "hi")}}); err != nil {
		t.Fatal(err)
	}
	if r, err := st.Recv(); err != nil || r.GetAck() == nil {
		t.Fatalf("owner submit: %v %v", r, err)
	}
	if _, err := avc.Log(ctx, &pb.LogRequest{Board: "room"}); err != nil {
		t.Fatalf("owner log: %v", err)
	}

	// Berk is a stranger on every path
	bs, _ := berk.Subscribe(ctx, &pb.SubscribeRequest{Board: "room", Full: true})
	if c := code(firstRecv(t, bs, &pb.Update{})); c != codes.PermissionDenied {
		t.Fatalf("stranger subscribe: %v", c)
	}
	sub, _ := berk.Submit(ctx)
	_ = sub.Send(&pb.Txn{Board: "room", Client: "berk-cli", Cs: 1, Ops: []*pb.Op{createCard("berk-cli", "c2", "no")}})
	if _, err := sub.Recv(); code(err) != codes.PermissionDenied {
		t.Fatalf("stranger submit: %v", err)
	}
	ws, _ := berk.Watch(ctx, &pb.WatchRequest{Board: "room"})
	if code(firstRecv(t, ws, &pb.VersionEvent{})) != codes.PermissionDenied {
		t.Fatal("stranger watch")
	}
	for name, err := range map[string]error{
		"log":    errOf(bvc.Log(ctx, &pb.LogRequest{Board: "room"})),
		"diff":   errOf(bvc.Diff(ctx, &pb.DiffRequest{Board: "room"})),
		"commit": errOf(bvc.Commit(ctx, &pb.CommitRequest{Board: "room", Message: "x"})),
		"revert": errOf(bvc.Revert(ctx, &pb.RevertRequest{Board: "room"})),
		"branch": errOf(bvc.CreateBranch(ctx, &pb.CreateBranchRequest{Board: "room", Name: "b"})),
		"list":   errOf(bvc.ListBranches(ctx, &pb.ListBranchesRequest{Board: "room"})),
		"merge":  errOf(bvc.Merge(ctx, &pb.MergeRequest{Board: "room", From: "b"})),
	} {
		if code(err) != codes.PermissionDenied {
			t.Errorf("stranger %s: %v", name, err)
		}
	}

	// the owner adds Berk to the members: now it works
	if err := e.a.Access.SetMembers("room", e.a.Store.UserByName("Ayla"), []string{"Berk"}, ""); err != nil {
		t.Fatal(err)
	}
	bs, _ = berk.Subscribe(ctx, &pb.SubscribeRequest{Board: "room", Full: true})
	if err := firstRecv(t, bs, &pb.Update{}); err != nil {
		t.Fatalf("member subscribe: %v", err)
	}
	if _, err := bvc.Log(ctx, &pb.LogRequest{Board: "room"}); err != nil {
		t.Fatalf("member log: %v", err)
	}
}

func errOf(_ any, err error) error { return err }

func TestGRPCAccessEndsMidStream(t *testing.T) {
	e := startAuth(t, nil)
	e.srv.Recheck = 50 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	ayla, _ := e.dial(e.tokens["Ayla"])
	berk, _ := e.dial(e.tokens["Berk"])
	st, _ := ayla.Submit(ctx)
	_ = st.Send(&pb.Txn{Board: "room", Client: "a", Cs: 1, Ops: []*pb.Op{createCard("a", "c1", "x")}})
	if _, err := st.Recv(); err != nil {
		t.Fatal(err)
	}
	owner := e.a.Store.UserByName("Ayla")
	_ = e.a.Access.SetMembers("room", owner, []string{"Berk"}, "")
	bs, _ := berk.Subscribe(ctx, &pb.SubscribeRequest{Board: "room", Full: true})
	if err := bs.RecvMsg(&pb.Update{}); err != nil {
		t.Fatal(err)
	}
	_ = e.a.Access.SetMembers("room", owner, nil, "")
	for {
		if err := bs.RecvMsg(&pb.Update{}); err != nil {
			if c := code(err); c != codes.Canceled && c != codes.Unavailable {
				t.Fatalf("stream ended with %v", err)
			}
			return
		}
	}
}

func TestGRPCSubmitRateLimit(t *testing.T) {
	e := startAuth(t, func(c *auth.Config) { c.Limits.OpsPerSec = 2 })
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	ayla, _ := e.dial(e.tokens["Ayla"])
	st, _ := ayla.Submit(ctx)
	var last error
	for i := uint64(1); i <= 20 && last == nil; i++ {
		_ = st.Send(&pb.Txn{Board: "room", Client: "a", Cs: i, Ops: []*pb.Op{createCard("a", "c"+string(rune('a'+i)), "x")}})
		_, last = st.Recv()
	}
	if code(last) != codes.ResourceExhausted {
		t.Fatalf("expected ResourceExhausted, got %v", last)
	}
}
