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
)

func setup(t *testing.T) string {
	t.Helper()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := board.NewHub(board.Config{Dir: t.TempDir(), NoSync: true, Log: log})
	t.Cleanup(hub.Close)
	srv := httptest.NewServer(&Handler{Hub: hub, OriginPatterns: []string{"*"}, Log: log})
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http") + "/?board=room1"
}

func dial(t *testing.T, url, client string) (*websocket.Conn, context.Context) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	t.Cleanup(cancel)
	c, _, err := websocket.Dial(ctx, url, nil)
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

func readUntil(t *testing.T, c *websocket.Conn, ctx context.Context, typ string) map[string]any {
	t.Helper()
	for {
		_, b, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("waiting for %s: %v", typ, err)
		}
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		if m["t"] == typ {
			return m
		}
	}
}

func TestTwoSocketsShareABoard(t *testing.T) {
	url := setup(t)
	a, actx := dial(t, url, "alice")
	b, bctx := dial(t, url, "bob")
	readUntil(t, a, actx, "sync")
	readUntil(t, b, bctx, "sync")

	txn := `{"t":"txn","cs":1,"ops":[{"type":"card.create","id":"c1","kind":"note","stamp":{"w":` +
		itoa(time.Now().UnixMilli()) + `,"c":0,"n":"alice"},"fields":{"text":"hello"}}]}`
	if err := a.Write(actx, websocket.MessageText, []byte(txn)); err != nil {
		t.Fatal(err)
	}
	for _, p := range []struct {
		c   *websocket.Conn
		ctx context.Context
	}{{a, actx}, {b, bctx}} {
		m := readUntil(t, p.c, p.ctx, "commit")
		cm := m["commit"].(map[string]any)
		if cm["seq"].(float64) != 1 || cm["client"] != "alice" {
			t.Errorf("commit = %v", cm)
		}
	}
}

func TestBadHelloIsClosed(t *testing.T) {
	url := setup(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"txn","cs":1,"ops":[]}`))
	if _, _, err := c.Read(ctx); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Errorf("want policy violation, got %v", err)
	}
}

func TestUnknownBoardIdRejected(t *testing.T) {
	url := strings.Replace(setup(t), "room1", "../etc", 1)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, resp, err := websocket.Dial(ctx, url, nil); err == nil || resp == nil || resp.StatusCode != 400 {
		t.Errorf("want 400, got err=%v resp=%v", err, resp)
	}
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }
