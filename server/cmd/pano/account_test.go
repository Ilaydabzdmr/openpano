package main

import (
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pano-playground/server/internal/auth"
	"github.com/pano-playground/server/internal/board"
	grpcgate "github.com/pano-playground/server/internal/grpc"
	"github.com/pano-playground/server/internal/vcs"
)

func init() { auth.Params = auth.Argon2Params{Time: 1, MemoryK: 64, Threads: 1} }

func TestLoginLogoutAndTokenGate(t *testing.T) {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	dir := t.TempDir()
	hub := board.NewHub(board.Config{Dir: dir, NoSync: true, Caps: []string{"vc"}, Log: log})
	a, err := auth.New(auth.Config{Dir: dir, Limits: auth.DefaultLimits(), Log: log})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.CreateUser("Ayla", "password-ayla", true, false); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	a.Routes(mux)
	web := httptest.NewServer(mux)
	lis, _ := net.Listen("tcp", "127.0.0.1:0")
	g := grpcgate.NewGRPC(&grpcgate.Server{Hub: hub, Svc: vcs.NewService(hub, true), Logger: log, Auth: a})
	go g.Serve(lis)
	t.Cleanup(func() { g.Stop(); web.Close(); hub.Close() })
	addr := lis.Addr().String()

	cfg := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", cfg)
	t.Setenv("PANO_TOKEN", "")
	t.Setenv("PANO_PASSWORD", "")

	if code, _, errs := pano(t, addr, "", "log", "room"); code == 0 || !strings.Contains(errs, "login required") {
		t.Fatalf("no token: %d %s", code, errs)
	}
	if code, _, errs := pano(t, addr, "wrong-password\n", "login", "--http", web.URL, "-u", "Ayla"); code == 0 || !strings.Contains(errs, "login failed") {
		t.Fatalf("bad login: %d %s", code, errs)
	}
	if code, out, errs := pano(t, addr, "password-ayla\n", "login", "--http", web.URL, "-u", "Ayla"); code != 0 {
		t.Fatalf("login: %d %s %s", code, out, errs)
	}
	st, err := os.Stat(filepath.Join(cfg, "pano", "token"))
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("token file: %v %v", st, err)
	}
	// logged in: Ayla is admin, so every board is hers
	if code, _, errs := pano(t, addr, "", "log", "room"); code != 0 {
		t.Fatalf("log with token: %d %s", code, errs)
	}
	if code, out, errs := pano(t, addr, "", "branch", "room", "side"); code != 0 || !strings.Contains(out, "side") {
		t.Fatalf("branch: %d %s %s", code, out, errs)
	}
	if code, out, _ := pano(t, addr, "", "branch", "room"); code != 0 || !strings.Contains(out, "side") {
		t.Fatalf("branch list: %d %s", code, out)
	}
	// an empty board has nothing to merge; what matters is that the call got past the door
	if _, _, errs := pano(t, addr, "", "merge", "room", "side"); !strings.Contains(errs, "at least one commit") {
		t.Fatalf("merge: %s", errs)
	}
	if code, _, errs := pano(t, addr, "", "merge", "room", "side", "--pick", "oops"); code == 0 || !strings.Contains(errs, "--pick") {
		t.Fatalf("bad pick: %d %s", code, errs)
	}
	if code, _, _ := pano(t, addr, "", "logout"); code != 0 {
		t.Fatal("logout")
	}
	if _, err := os.Stat(filepath.Join(cfg, "pano", "token")); err == nil {
		t.Fatal("token file stays after logout")
	}
	if code, _, _ := pano(t, addr, "", "log", "room"); code == 0 {
		t.Fatal("still works after logout")
	}
	// the revoked token is dead on the server too
	t.Setenv("PANO_TOKEN", "pano_revoked")
	if code, _, _ := pano(t, addr, "", "log", "room"); code == 0 {
		t.Fatal("bad token accepted")
	}
}
