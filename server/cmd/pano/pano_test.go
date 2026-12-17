package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pano-playground/server/internal/board"
	grpcgate "github.com/pano-playground/server/internal/grpc"
	"github.com/pano-playground/server/internal/vcs"
)

// startServer runs a real panod door (hub + gRPC) on a free port.
func startServer(t *testing.T) string {
	t.Helper()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := board.NewHub(board.Config{Dir: t.TempDir(), NoSync: true, SnapshotEvery: 50, Log: log})
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	g := grpcgate.NewGRPC(&grpcgate.Server{Hub: hub, Svc: vcs.NewService(hub, true), Logger: log})
	go g.Serve(lis)
	t.Cleanup(func() { g.Stop(); hub.Close() })
	return lis.Addr().String()
}

// pano runs the CLI in-process and returns exit code, stdout, stderr.
func pano(t *testing.T, addr, stdin string, args ...string) (int, string, string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var out, errb bytes.Buffer
	code := run(ctx, append([]string{"--addr", addr, "--author", "tester"}, args...), strings.NewReader(stdin), &out, &errb)
	return code, out.String(), errb.String()
}

func writeFile(t *testing.T, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "op.json")
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

const twoCards = `{"board":"room","ops":[
 {"type":"card.create","id":"a","kind":"note","fields":{"text":"hello"}},
 {"type":"card.create","id":"b","kind":"note","fields":{"text":"world"}},
 {"type":"edge.create","id":"e1","from":"a","to":"b"}]}`

func TestApplyThenWatchExport(t *testing.T) {
	addr := startServer(t)
	code, out, errs := pano(t, addr, "", "apply", writeFile(t, twoCards))
	if code != 0 || !strings.Contains(out, "ok, board is at #1") {
		t.Fatalf("apply: code %d out %q err %q", code, out, errs)
	}
	// watch -n 1 replays history and stops by itself
	code, out, errs = pano(t, addr, "", "watch", "room", "-n", "1")
	if code != 0 || !strings.Contains(out, "+card a") || !strings.Contains(out, "+edge e1 a->b") {
		t.Fatalf("watch: code %d out %q err %q", code, out, errs)
	}
	code, out, _ = pano(t, addr, "", "--json", "watch", "room", "-n", "1")
	var c struct {
		Seq uint64
		Ops []json.RawMessage
	}
	if code != 0 || json.Unmarshal([]byte(strings.TrimSpace(out)), &c) != nil || c.Seq != 1 || len(c.Ops) != 3 {
		t.Fatalf("watch --json: %d %q", code, out)
	}
	code, out, errs = pano(t, addr, "", "export", "room")
	if code != 0 || !strings.Contains(out, `"pano-export/1"`) || !strings.Contains(out, `"hello"`) {
		t.Fatalf("export: %d %q %q", code, out, errs)
	}
}

func TestApplyRejectExitsNonZero(t *testing.T) {
	addr := startServer(t)
	if code, _, e := pano(t, addr, "", "apply", writeFile(t, twoCards)); code != 0 {
		t.Fatal(e)
	}
	// same card ids again: the server's validation says no
	code, _, errs := pano(t, addr, "", "apply", writeFile(t, twoCards))
	if code != 1 || !strings.Contains(errs, "rejected") {
		t.Fatalf("code %d err %q", code, errs)
	}
	if code, _, _ := pano(t, addr, "", "apply"); code != 2 {
		t.Fatalf("missing file should be a usage error, got %d", code)
	}
	if code, _, _ := pano(t, addr, "", "nope"); code != 2 {
		t.Fatalf("unknown command should be 2, got %d", code)
	}
}

func TestExportImportRoundTrip(t *testing.T) {
	src, dst := startServer(t), startServer(t)
	if code, _, e := pano(t, src, "", "apply", writeFile(t, twoCards)); code != 0 {
		t.Fatal(e)
	}
	_, exp, _ := pano(t, src, "", "export", "room")

	code, out, errs := pano(t, dst, exp, "import", "copy")
	if code != 0 || !strings.Contains(out, "imported 3 ops") {
		t.Fatalf("import: %d %q %q", code, out, errs)
	}
	_, exp2, _ := pano(t, dst, "", "export", "copy")
	var a, b exportFile
	json.Unmarshal([]byte(exp), &a)
	json.Unmarshal([]byte(exp2), &b)
	a.Board, b.Board, a.Seq, b.Seq = "", "", 0, 0
	ja, _ := json.Marshal(a)
	jb, _ := json.Marshal(b)
	if string(ja) != string(jb) {
		t.Fatalf("round trip differs:\n%s\n%s", ja, jb)
	}
	// importing again is a merge: only the two cards with fields are set again, nothing is created twice
	code, out, errs = pano(t, dst, exp, "import", "copy")
	if code != 0 || !strings.Contains(out, "imported 2 ops") {
		t.Fatalf("second import: %d %q %q", code, out, errs)
	}
	_, exp3, _ := pano(t, dst, "", "export", "copy")
	json.Unmarshal([]byte(exp3), &b)
	if len(b.Cards) != 2 || len(b.Edges) != 1 {
		t.Fatalf("after merge: %d cards %d edges", len(b.Cards), len(b.Edges))
	}
	if code, _, _ := pano(t, dst, `{"format":"other"}`, "import", "copy"); code != 1 {
		t.Fatal("foreign format must fail")
	}
}

func TestLogCommitRevert(t *testing.T) {
	addr := startServer(t)
	pano(t, addr, "", "apply", writeFile(t, `{"board":"room","ops":[{"type":"card.create","id":"a","kind":"note"}]}`))
	code, out, errs := pano(t, addr, "", "commit", "room", "-m", "one card")
	if code != 0 || !strings.Contains(out, "one card") || !strings.Contains(out, "tester") {
		t.Fatalf("commit: %d %q %q", code, out, errs)
	}
	_, js, _ := pano(t, addr, "", "--json", "commit", "room", "-m", "same")
	var e struct{ Hash string }
	json.Unmarshal([]byte(js), &e)
	pano(t, addr, "", "apply", writeFile(t, `{"board":"room","ops":[{"type":"card.create","id":"b","kind":"note"}]}`))
	pano(t, addr, "", "commit", "room", "-m", "two cards")

	code, out, _ = pano(t, addr, "", "log", "room")
	if code != 0 || !strings.Contains(out, "two cards") || !strings.Contains(out, "one card") {
		t.Fatalf("log: %d %q", code, out)
	}
	code, out, _ = pano(t, addr, "", "--json", "log", "room", "-n", "1")
	var l []map[string]any
	if code != 0 || json.Unmarshal([]byte(out), &l) != nil || len(l) != 1 {
		t.Fatalf("log --json: %d %q", code, out)
	}
	code, out, errs = pano(t, addr, "", "revert", "room", e.Hash)
	if code != 0 || !strings.Contains(out, "reverted") {
		t.Fatalf("revert: %d %q %q", code, out, errs)
	}
	_, exp, _ := pano(t, addr, "", "export", "room")
	var x exportFile
	json.Unmarshal([]byte(exp), &x)
	if len(x.Cards) != 1 {
		t.Fatalf("after revert want 1 card, got %d", len(x.Cards))
	}
	if code, _, _ := pano(t, addr, "", "revert", "room", "nonexistent"); code != 1 {
		t.Fatal("revert to unknown ref must fail")
	}
}

func TestUnknownBoardAndNoServer(t *testing.T) {
	addr := startServer(t)
	if code, _, _ := pano(t, addr, "", "watch", "Bad Id!", "-n", "1"); code != 1 {
		t.Fatal("bad board id must fail, not hang")
	}
	// nothing listening: the call fails with an error, not a hang
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var out, errb bytes.Buffer
	if code := run(ctx, []string{"--addr", "127.0.0.1:1", "log", "room"}, strings.NewReader(""), &out, &errb); code != 1 {
		t.Fatalf("code %d", code)
	}
}
