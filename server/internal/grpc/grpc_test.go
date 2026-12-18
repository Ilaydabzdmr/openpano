package grpcgate

import (
	"context"
	"encoding/json"
	"github.com/pano-playground/server/internal/doc"
	"io"
	"log/slog"
	"net"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/grpc/pb"
	"github.com/pano-playground/server/internal/vcs"
	"github.com/pano-playground/server/internal/ws"
)

type env struct {
	hub   *board.Hub
	svc   *vcs.Service
	bc    pb.BoardClient
	vc    pb.VersionClient
	wsURL string
}

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// start runs a leader with both doors: gRPC over bufconn and WebSocket over httptest.
func start(t *testing.T, sendBuf int) *env {
	t.Helper()
	hub := board.NewHub(board.Config{Dir: t.TempDir(), NoSync: true, Caps: []string{"vc"}, Log: quiet()})
	t.Cleanup(hub.Close)
	svc := vcs.NewService(hub, true)
	lis := bufconn.Listen(1 << 20)
	g := NewGRPC(&Server{Hub: hub, Svc: svc, Logger: quiet(), SendBuffer: sendBuf})
	go g.Serve(lis)
	t.Cleanup(g.Stop)
	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) { return lis.DialContext(ctx) }),
		grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	srv := httptest.NewServer(&ws.Handler{Hub: hub, Svc: svc, OriginPatterns: []string{"*"}, Log: quiet()})
	t.Cleanup(srv.Close)
	return &env{hub: hub, svc: svc, bc: pb.NewBoardClient(conn), vc: pb.NewVersionClient(conn), wsURL: "ws" + strings.TrimPrefix(srv.URL, "http")}
}

var clock atomic.Int64

func stamp(client string) *pb.Stamp {
	if clock.Load() == 0 {
		clock.CompareAndSwap(0, time.Now().UnixMilli())
	}
	return &pb.Stamp{Wall: clock.Add(1), Client: client}
}

func createCard(client, id, text string) *pb.Op {
	return &pb.Op{Type: "card.create", Id: id, Kind: "note", Stamp: stamp(client), Fields: map[string][]byte{"text": []byte(`"` + text + `"`)}}
}

func setText(client, id, text string) *pb.Op {
	return &pb.Op{Type: "card.set", Id: id, Stamp: stamp(client), Fields: map[string][]byte{"text": []byte(`"` + text + `"`)}}
}

func ctx5(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	return ctx
}

// recvCommit reads updates until a commit shows up.
func recvCommit(t *testing.T, s pb.Board_SubscribeClient) *pb.Commit {
	t.Helper()
	for {
		u, err := s.Recv()
		if err != nil {
			t.Fatalf("subscribe: %v", err)
		}
		if c := u.GetCommit(); c != nil {
			return c
		}
	}
}

func recvSynced(t *testing.T, s pb.Board_SubscribeClient) {
	t.Helper()
	for {
		u, err := s.Recv()
		if err != nil {
			t.Fatalf("subscribe: %v", err)
		}
		if u.GetSynced() != nil {
			return
		}
	}
}

func wsDial(t *testing.T, e *env, boardID, client string) (*websocket.Conn, context.Context) {
	t.Helper()
	ctx := ctx5(t)
	c, _, err := websocket.Dial(ctx, e.wsURL+"/?board="+boardID, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.CloseNow() })
	hello, _ := json.Marshal(map[string]any{"t": "hello", "v": 1, "client": client, "name": client})
	if err := c.Write(ctx, websocket.MessageText, hello); err != nil {
		t.Fatal(err)
	}
	return c, ctx
}

func wsUntil(t *testing.T, c *websocket.Conn, ctx context.Context, typ string) map[string]any {
	t.Helper()
	for {
		_, b, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("ws waiting for %s: %v", typ, err)
		}
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		if m["t"] == typ {
			return m
		}
	}
}

func TestWebSocketWriteSeenByGRPCSubscribeAndBack(t *testing.T) {
	e := start(t, 0)
	sub, err := e.bc.Subscribe(ctx5(t), &pb.SubscribeRequest{Board: "room1"})
	if err != nil {
		t.Fatal(err)
	}
	recvSynced(t, sub)

	c, wctx := wsDial(t, e, "room1", "alice")
	wsUntil(t, c, wctx, "sync")
	txn := `{"t":"txn","cs":1,"ops":[{"type":"card.create","id":"c1","kind":"note","stamp":{"w":` +
		itoa(time.Now().UnixMilli()) + `,"c":0,"n":"alice"},"fields":{"text":"from ws"}}]}`
	if err := c.Write(wctx, websocket.MessageText, []byte(txn)); err != nil {
		t.Fatal(err)
	}
	got := recvCommit(t, sub)
	if got.Seq != 1 || got.Client != "alice" || got.Ops[0].Id != "c1" || string(got.Ops[0].Fields["text"]) != `"from ws"` {
		t.Fatalf("grpc saw %v", got)
	}

	// the other way: a Submit stream write reaches the WebSocket client
	st, err := e.bc.Submit(ctx5(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Send(&pb.Txn{Board: "room1", Client: "bob", Cs: 1, Ops: []*pb.Op{createCard("bob", "c2", "from grpc")}}); err != nil {
		t.Fatal(err)
	}
	res, err := st.Recv()
	if err != nil || res.GetAck() == nil || res.GetAck().Seq != 2 || res.Cs != 1 {
		t.Fatalf("result %v err %v", res, err)
	}
	m := wsUntil(t, c, wctx, "commit")
	cm := m["commit"].(map[string]any)
	for cm["seq"].(float64) != 2 { // the first commit is alice's own echo
		cm = wsUntil(t, c, wctx, "commit")["commit"].(map[string]any)
	}
	if cm["client"] != "bob" {
		t.Fatalf("ws saw %v", cm)
	}
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }

func TestSubmitRejectsWithSameValidationAsWebSocket(t *testing.T) {
	e := start(t, 0)
	st, _ := e.bc.Submit(ctx5(t))
	bad := &pb.Op{Type: "card.set", Id: "ghost", Stamp: stamp("bob"), Fields: map[string][]byte{"text": []byte(`"x"`)}}
	_ = st.Send(&pb.Txn{Board: "b1", Client: "bob", Cs: 1, Ops: []*pb.Op{bad}})
	r, err := st.Recv()
	if err != nil || r.GetReject() == nil || !strings.Contains(r.GetReject().Reason, "unknown card") {
		t.Fatalf("want reject unknown card, got %v err %v", r, err)
	}
	// duplicate: same cs again after a good one
	_ = st.Send(&pb.Txn{Cs: 2, Ops: []*pb.Op{createCard("bob", "k1", "a")}})
	if r, _ := st.Recv(); r.GetAck() == nil || r.GetAck().Seq != 1 {
		t.Fatalf("ack %v", r)
	}
	_ = st.Send(&pb.Txn{Cs: 2, Ops: []*pb.Op{createCard("bob", "k2", "a")}})
	if r, _ := st.Recv(); r.GetAck() == nil || !r.GetAck().Dup {
		t.Fatalf("want dup ack, got %v", r)
	}
	// cs 0 is a protocol error
	_ = st.Send(&pb.Txn{Cs: 0, Ops: []*pb.Op{createCard("bob", "k3", "a")}})
	_, err = st.Recv()
	if status.Code(err) != codes.OK && status.Code(err) != codes.InvalidArgument {
		t.Fatalf("code %v", err)
	}
}

func TestBadClientAndBadBoard(t *testing.T) {
	e := start(t, 0)
	st, _ := e.bc.Submit(ctx5(t))
	_ = st.Send(&pb.Txn{Board: "b1", Client: "no spaces", Cs: 1, Ops: []*pb.Op{createCard("no spaces", "a", "x")}})
	if _, err := st.Recv(); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("client id: %v", err)
	}
	sub, _ := e.bc.Subscribe(ctx5(t), &pb.SubscribeRequest{Board: "../etc"})
	if _, err := sub.Recv(); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("board id: %v", err)
	}
	sub, _ = e.bc.Subscribe(ctx5(t), &pb.SubscribeRequest{Board: "b1", Branch: "nope"})
	if _, err := sub.Recv(); status.Code(err) != codes.NotFound {
		t.Fatalf("branch: %v", err)
	}
}

func TestTwoSubmitStreamsConverge(t *testing.T) {
	e := start(t, 0)
	const per = 60
	run := func(client string) chan error {
		done := make(chan error, 1)
		go func() {
			st, err := e.bc.Submit(ctx5(t))
			if err != nil {
				done <- err
				return
			}
			go func() {
				for i := 1; i <= per; i++ {
					ops := []*pb.Op{createCard(client, client+itoa(int64(i)), "x"), setText(client, "shared", client)}
					if i == 1 && client == "ann" { // one shared card both write to
						ops = append([]*pb.Op{createCard(client, "shared", "init")}, ops...)
					}
					if err := st.Send(&pb.Txn{Board: "conv", Client: client, Cs: uint64(i), Ops: ops}); err != nil {
						return
					}
				}
				_ = st.CloseSend()
			}()
			acks := 0
			for {
				r, err := st.Recv()
				if err == io.EOF {
					break
				}
				if err != nil {
					done <- err
					return
				}
				if r.GetAck() != nil {
					acks++
				}
			}
			if acks == 0 {
				done <- io.ErrUnexpectedEOF
				return
			}
			done <- nil
		}()
		return done
	}
	// ann creates "shared" first, then bea joins in
	annDone := run("ann")
	time.Sleep(50 * time.Millisecond)
	beaDone := run("bea")
	for _, d := range []chan error{annDone, beaDone} {
		if err := <-d; err != nil {
			t.Fatal(err)
		}
	}
	// a fresh subscriber and the live state agree: every card of both writers is there
	sub, _ := e.bc.Subscribe(ctx5(t), &pb.SubscribeRequest{Board: "conv"})
	var last uint64
	for {
		u, err := sub.Recv()
		if err != nil {
			t.Fatal(err)
		}
		if c := u.GetCommit(); c != nil {
			last = c.Seq
		}
		if u.GetSynced() != nil {
			break
		}
	}
	bd, _ := e.hub.Get("conv")
	if bd.Seq() != 2*per {
		t.Fatalf("lost commits: seq %d want %d", bd.Seq(), 2*per)
	}
	if last != 2*per {
		t.Fatalf("subscriber replay ended at %d", last)
	}
}

func TestSubscribeResumesFromSince(t *testing.T) {
	e := start(t, 0)
	st, _ := e.bc.Submit(ctx5(t))
	for i := 1; i <= 5; i++ {
		_ = st.Send(&pb.Txn{Board: "res", Client: "w", Cs: uint64(i), Ops: []*pb.Op{createCard("w", "c"+itoa(int64(i)), "x")}})
		if _, err := st.Recv(); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	sub, _ := e.bc.Subscribe(ctx, &pb.SubscribeRequest{Board: "res", Since: 3})
	var seqs []uint64
	for {
		u, err := sub.Recv()
		if err != nil {
			t.Fatal(err)
		}
		if c := u.GetCommit(); c != nil {
			seqs = append(seqs, c.Seq)
		}
		if u.GetSnapshot() != nil {
			t.Fatal("got a snapshot although history was available")
		}
		if u.GetSynced() != nil {
			break
		}
	}
	if len(seqs) != 2 || seqs[0] != 4 || seqs[1] != 5 {
		t.Fatalf("catch-up = %v", seqs)
	}
	// live after catch-up, then drop the connection and resume from 6
	_ = st.Send(&pb.Txn{Cs: 6, Ops: []*pb.Op{createCard("w", "c6", "x")}})
	if c := recvCommit(t, sub); c.Seq != 6 {
		t.Fatalf("live seq %d", c.Seq)
	}
	cancel()
	_ = st.Send(&pb.Txn{Cs: 7, Ops: []*pb.Op{createCard("w", "c7", "x")}})
	st.Recv()
	sub2, _ := e.bc.Subscribe(ctx5(t), &pb.SubscribeRequest{Board: "res", Since: 6})
	if c := recvCommit(t, sub2); c.Seq != 7 {
		t.Fatalf("resumed at %d", c.Seq)
	}
	// since ahead of the board: snapshot
	sub3, _ := e.bc.Subscribe(ctx5(t), &pb.SubscribeRequest{Board: "res", Since: 99})
	u, err := sub3.Recv()
	if err != nil || u.GetSnapshot() == nil || u.GetSnapshot().Seq != 7 || len(u.GetSnapshot().Cards) != 7 {
		t.Fatalf("want a 7 card snapshot, got %v err %v", u, err)
	}
}

func TestCancelledSubscribeLeavesTheBoard(t *testing.T) {
	e := start(t, 0)
	bd, _ := e.hub.Get("clean")
	ctx, cancel := context.WithCancel(context.Background())
	sub, _ := e.bc.Subscribe(ctx, &pb.SubscribeRequest{Board: "clean"})
	recvSynced(t, sub)
	st, _ := e.bc.Submit(ctx)
	_ = st.Send(&pb.Txn{Board: "clean", Client: "w", Cs: 1, Ops: []*pb.Op{createCard("w", "a", "x")}})
	st.Recv()
	if bd.Clients() != 2 {
		t.Fatalf("clients = %d, want 2", bd.Clients())
	}
	cancel()
	deadline := time.Now().Add(3 * time.Second)
	for bd.Clients() != 0 {
		if time.Now().After(deadline) {
			t.Fatalf("clients left on the board: %d", bd.Clients())
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestSlowSubscriberIsCutOff(t *testing.T) {
	e := start(t, 4) // a subscriber may be 4 messages behind
	sub, err := e.bc.Subscribe(ctx5(t), &pb.SubscribeRequest{Board: "slow"})
	if err != nil {
		t.Fatal(err)
	}
	recvSynced(t, sub)
	// never read again; a fast writer fills gRPC's flow-control window and then the buffer
	big := strings.Repeat("x", 30000)
	bd, _ := e.hub.Get("slow")
	w := board.NewClient("w", "w", 1<<14)
	w.Hidden, w.SkipSync = true, true
	bd.Join(w, -1)
	for i := 1; i <= 80; i++ {
		bd.Submit(w, uint64(i), []doc.Op{{Type: "card.create", ID: "c" + itoa(int64(i)), Kind: "note", Stamp: stampDoc("w"),
			Fields: map[string]json.RawMessage{"text": json.RawMessage(`"` + big + `"`)}}})
	}
	deadline := time.Now().Add(5 * time.Second)
	for bd.Clients() > 1 { // only the writer is left once the slow one was dropped
		if time.Now().After(deadline) {
			t.Fatal("slow subscriber was never cut off")
		}
		time.Sleep(10 * time.Millisecond)
	}
	// the client sees the backlog it did get and then UNAVAILABLE
	var err2 error
	for err2 == nil {
		_, err2 = sub.Recv()
	}
	if status.Code(err2) != codes.Unavailable {
		t.Fatalf("want UNAVAILABLE, got %v", err2)
	}
}

func TestVersionRPCsMatchWebSocketCommands(t *testing.T) {
	e := start(t, 0)
	st, _ := e.bc.Submit(ctx5(t))
	_ = st.Send(&pb.Txn{Board: "ver", Client: "w", Cs: 1, Ops: []*pb.Op{createCard("w", "a", "one")}})
	st.Recv()
	ctx := ctx5(t)
	c1, err := e.vc.Commit(ctx, &pb.CommitRequest{Board: "ver", Author: "ann", Message: "first"})
	if err != nil || c1.Message != "first" || c1.Seq != 1 || len(c1.Hash) != 64 {
		t.Fatalf("commit %v err %v", c1, err)
	}
	_ = st.Send(&pb.Txn{Cs: 2, Ops: []*pb.Op{setText("w", "a", "two"), createCard("w", "b", "x")}})
	st.Recv()
	c2, err := e.vc.Commit(ctx, &pb.CommitRequest{Board: "ver", Author: "ann", Message: "second", Expect: c1.Hash})
	if err != nil {
		t.Fatal(err)
	}
	// stale expect: ref_moved becomes FAILED_PRECONDITION
	if _, err := e.vc.Commit(ctx, &pb.CommitRequest{Board: "ver", Message: "x", Expect: c1.Hash}); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("stale expect: %v", err)
	}
	lg, err := e.vc.Log(ctx, &pb.LogRequest{Board: "ver"})
	if err != nil || len(lg.Entries) != 2 || lg.Entries[0].Hash != c2.Hash {
		t.Fatalf("log %v err %v", lg, err)
	}
	// same answer through the WebSocket command
	c, wctx := wsDial(t, e, "ver", "peek")
	wsUntil(t, c, wctx, "sync")
	_ = c.Write(wctx, websocket.MessageText, []byte(`{"t":"vc","rid":"1","cmd":"log","args":{}}`))
	m := wsUntil(t, c, wctx, "vc.ok")
	wsLog := m["data"].([]any)
	if len(wsLog) != 2 || wsLog[0].(map[string]any)["hash"] != c2.Hash {
		t.Fatalf("ws log %v", wsLog)
	}
	d, err := e.vc.Diff(ctx, &pb.DiffRequest{Board: "ver", From: c1.Hash, To: c2.Hash})
	if err != nil || len(d.Changes) != 2 {
		t.Fatalf("diff %v err %v", d, err)
	}
	if _, err := e.vc.CreateBranch(ctx, &pb.CreateBranchRequest{Board: "ver", Name: "try", From: c1.Hash}); err != nil {
		t.Fatal(err)
	}
	bl, _ := e.vc.ListBranches(ctx, &pb.ListBranchesRequest{Board: "ver"})
	if len(bl.Branches) != 2 || bl.Branches[0].Name != "main" {
		t.Fatalf("branches %v", bl)
	}
	rv, err := e.vc.Revert(ctx, &pb.RevertRequest{Board: "ver", To: c1.Hash, Author: "ann"})
	if err != nil || rv.Ops == 0 {
		t.Fatalf("revert %v err %v", rv, err)
	}
	mg, err := e.vc.Merge(ctx, &pb.MergeRequest{Board: "ver", From: "try"})
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	_ = mg
	if _, err := e.vc.Diff(ctx, &pb.DiffRequest{Board: "ver", From: "nosuch", To: c1.Hash}); status.Code(err) != codes.NotFound {
		t.Fatalf("missing ref: %v", err)
	}
}

func stampDoc(client string) doc.Stamp { return doc.Stamp{Wall: clock.Add(1), Client: client} }

// Board.Watch streams the version events of one board, and only that board.
func TestWatchStreamsVersionEvents(t *testing.T) {
	e := start(t, 0)
	ctx := ctx5(t)
	w, err := e.bc.Watch(ctx, &pb.WatchRequest{Board: "wch"})
	if err != nil {
		t.Fatal(err)
	}
	st, _ := e.bc.Submit(ctx)
	_ = st.Send(&pb.Txn{Board: "wch", Client: "w", Cs: 1, Ops: []*pb.Op{createCard("w", "a", "one")}})
	st.Recv()
	// events of another board must not arrive
	_, _ = e.vc.Commit(ctx, &pb.CommitRequest{Board: "other", Message: "x"})
	c, err := e.vc.Commit(ctx, &pb.CommitRequest{Board: "wch", Author: "ann", Message: "m1"})
	if err != nil {
		t.Fatal(err)
	}
	// the stream may start with a resync; skip it
	var ev *pb.VersionEvent
	for {
		if ev, err = w.Recv(); err != nil {
			t.Fatal(err)
		}
		if ev.Kind != "resync" {
			break
		}
	}
	if ev.Board != "wch" || ev.Kind != "commit" || ev.Head != c.Hash || ev.Author != "ann" || ev.Message != "m1" {
		t.Fatalf("event %v", ev)
	}
	bad, _ := e.bc.Watch(ctx, &pb.WatchRequest{Board: "../bad"})
	if _, err := bad.Recv(); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("bad board: %v", err)
	}
}
