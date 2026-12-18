package replica

import (
	"net"
	"strings"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"

	"github.com/pano-playground/server/internal/auth"
	"github.com/pano-playground/server/internal/board"
	grpcgate "github.com/pano-playground/server/internal/grpc"
)

func init() { auth.Params = auth.Argon2Params{Time: 1, MemoryK: 64, Threads: 1} }

// A leader that wants tokens: the replica follows only with an administrator's token.
func TestReplicaNeedsAnAdministratorToken(t *testing.T) {
	dir := t.TempDir()
	a, err := auth.New(auth.Config{Dir: dir, Limits: auth.DefaultLimits()})
	if err != nil {
		t.Fatal(err)
	}
	admin, _ := a.Store.CreateUser("Root", "password-root", true, false)
	plain, _ := a.Store.CreateUser("Ayla", "password-ayla", false, false)
	adminTok, _, _ := a.Store.NewToken(admin.ID, "replica")
	plainTok, _, _ := a.Store.NewToken(plain.ID, "replica")

	hub := board.NewHub(board.Config{Dir: dir, NoSync: true, SnapshotEvery: 5, Log: quiet()})
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	g := grpcgate.NewGRPC(&grpcgate.Server{Hub: hub, Logger: quiet(), Auth: a})
	go g.Serve(lis)
	l := &leader{dir: dir, addr: lis.Addr().String(), hub: hub, g: g}
	t.Cleanup(l.stop)
	write(t, l, "w", 1, card("w", "c1", 1))

	follow := func(token string) *rep {
		opts := []grpc.DialOption{grpc.WithTransportCredentials(insecure.NewCredentials())}
		if token != "" {
			opts = append(opts, grpc.WithPerRPCCredentials(grpcgate.BearerToken(token, false)))
		}
		conn, err := grpc.NewClient(l.addr, opts...)
		if err != nil {
			t.Fatal(err)
		}
		f := New(conn, quiet())
		f.MaxBackoff = 100 * time.Millisecond
		h := board.NewHub(board.Config{Dir: t.TempDir(), NoSync: true, ReadOnly: true, Leader: l.addr, OnOpen: f.Follow, Log: quiet()})
		t.Cleanup(func() { f.Stop(); h.Close(); conn.Close() })
		return &rep{hub: h, f: f}
	}

	for name, tok := range map[string]string{"no token": "", "plain user": plainTok, "wrong token": "pano_nope"} {
		r := follow(tok)
		_ = state(t, r.hub) // opening the board starts following
		time.Sleep(400 * time.Millisecond)
		if s := state(t, r.hub); strings.Contains(s, `"c1"`) {
			t.Fatalf("%s: replica got the leader's data", name)
		}
	}
	r := follow(adminTok)
	_ = state(t, r.hub)
	converge(t, l, r)
}
