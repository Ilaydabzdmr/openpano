package ws

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/vcs"
)

func setupVC(t *testing.T, withSvc bool) string {
	t.Helper()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := board.NewHub(board.Config{Dir: t.TempDir(), NoSync: true, Caps: []string{"vc"}, Log: log})
	t.Cleanup(hub.Close)
	h := &Handler{Hub: hub, OriginPatterns: []string{"*"}, Log: log}
	if withSvc {
		h.Svc = vcs.NewService(hub, true)
	}
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http")
}

// vc sends one version command and waits for its answer.
func vc(t *testing.T, c *websocket.Conn, ctx context.Context, rid, cmd string, args map[string]any) map[string]any {
	t.Helper()
	b, _ := json.Marshal(map[string]any{"t": "vc", "rid": rid, "cmd": cmd, "args": args})
	if err := c.Write(ctx, websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}
	for {
		_, raw, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("waiting for answer to %s: %v", cmd, err)
		}
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		if (m["t"] == "vc.ok" || m["t"] == "vc.err") && m["rid"] == rid {
			return m
		}
	}
}

func addCard(t *testing.T, c *websocket.Conn, ctx context.Context, who string, cs int, id, text string) {
	t.Helper()
	b, _ := json.Marshal(map[string]any{"t": "txn", "cs": cs, "ops": []any{map[string]any{
		"type": "card.create", "id": id, "kind": "note",
		"fields": map[string]any{"text": text},
		"stamp":  map[string]any{"w": time.Now().UnixMilli() + int64(cs), "c": 0, "n": who},
	}}})
	if err := c.Write(ctx, websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}
	readUntil(t, c, ctx, "commit")
}

func TestVersionCommandsOverWebSocket(t *testing.T) {
	base := setupVC(t, true)
	c, ctx := dial(t, base+"/?board=room1", "u1")
	sync := readUntil(t, c, ctx, "sync")
	if caps, _ := sync["caps"].([]any); len(caps) != 1 || caps[0] != "vc" {
		t.Fatalf("sync caps: %v", sync["caps"])
	}
	addCard(t, c, ctx, "u1", 1, "c1", "one")

	r := vc(t, c, ctx, "1", "commit", map[string]any{"message": "ilk"})
	if r["t"] != "vc.ok" {
		t.Fatalf("commit: %v", r)
	}
	head := r["data"].(map[string]any)["hash"].(string)

	// a stale expect is a clean ref_moved error
	if e := vc(t, c, ctx, "2", "commit", map[string]any{"expect": strings.Repeat("a", 64)}); e["t"] != "vc.err" || e["code"] != "ref_moved" {
		t.Fatalf("stale expect: %v", e)
	}
	addCard(t, c, ctx, "u1", 2, "c2", "two")
	if r := vc(t, c, ctx, "3", "revert", map[string]any{"to": head}); r["t"] != "vc.ok" {
		t.Fatalf("revert: %v", r)
	}
	lg := vc(t, c, ctx, "4", "log", nil)["data"].([]any)
	if len(lg) != 2 {
		t.Fatalf("log should hold the commit and the revert: %v", lg)
	}
	if d := vc(t, c, ctx, "5", "diff", map[string]any{"from": head})["data"]; d != nil {
		if l, ok := d.([]any); ok && len(l) != 0 {
			t.Fatalf("after revert live equals the commit: %v", d)
		}
	}

	// branches: create, list, connect to it; unknown branch is refused
	if r := vc(t, c, ctx, "6", "branch.create", map[string]any{"name": "dal"}); r["t"] != "vc.ok" {
		t.Fatalf("branch.create: %v", r)
	}
	if l := vc(t, c, ctx, "7", "branch.list", nil)["data"].([]any); len(l) != 2 {
		t.Fatalf("branch.list: %v", l)
	}
	c2, ctx2 := dial(t, base+"/?board=room1&branch=dal", "u2")
	readUntil(t, c2, ctx2, "sync")
	addCard(t, c2, ctx2, "u2", 1, "only-on-branch", "x")
	if _, _, err := websocket.Dial(ctx, base+"/?board=room1&branch=yok", nil); err == nil {
		t.Fatal("dialing an unknown branch should fail")
	}

	if e := vc(t, c, ctx, "8", "nope", nil); e["code"] != "bad_request" {
		t.Fatalf("unknown command: %v", e)
	}
	if e := vc(t, c, ctx, "9", "revert", map[string]any{"to": "yok"}); e["t"] != "vc.err" || e["code"] != "not_found" {
		t.Fatalf("revert to unknown ref: %v", e)
	}
}

func TestVersionCommandsWithoutServiceSayUnsupported(t *testing.T) {
	c, ctx := dial(t, setupVC(t, false)+"/?board=room1", "u1")
	readUntil(t, c, ctx, "sync")
	if e := vc(t, c, ctx, "1", "log", nil); e["t"] != "vc.err" || e["code"] != "unsupported" {
		t.Fatalf("got %v", e)
	}
}
