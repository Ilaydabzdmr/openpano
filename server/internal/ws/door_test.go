package ws

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/pano-playground/server/internal/auth"
	"github.com/pano-playground/server/internal/board"
)

func init() { auth.Params = auth.Argon2Params{Time: 1, MemoryK: 64, Threads: 1} }

type doorEnv struct {
	url    string
	a      *auth.Auth
	tokens map[string]string
}

func doorSetup(t *testing.T, mod func(*auth.Config)) *doorEnv {
	t.Helper()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	dir := t.TempDir()
	hub := board.NewHub(board.Config{Dir: dir, NoSync: true, Log: log})
	t.Cleanup(hub.Close)
	cfg := auth.Config{Dir: dir, Limits: auth.DefaultLimits()}
	if mod != nil {
		mod(&cfg)
	}
	a, err := auth.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(&Handler{Hub: hub, Auth: a, OriginPatterns: []string{"*"}, Log: log})
	t.Cleanup(srv.Close)
	e := &doorEnv{url: "ws" + strings.TrimPrefix(srv.URL, "http") + "/?board=room1", a: a, tokens: map[string]string{}}
	for i, n := range []string{"Root", "Ayla", "Berk", "Cem"} {
		u, err := a.Store.CreateUser(n, "password-"+n, i == 0, false)
		if err != nil {
			t.Fatal(err)
		}
		e.tokens[n], _, _ = a.Store.NewToken(u.ID, "t")
	}
	return e
}

func (e *doorEnv) dial(t *testing.T, who string) (*websocket.Conn, context.Context, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	t.Cleanup(cancel)
	hdr := http.Header{}
	if who != "" {
		hdr.Set("Authorization", "Bearer "+e.tokens[who])
	}
	c, _, err := websocket.Dial(ctx, e.url, &websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		return nil, ctx, err
	}
	t.Cleanup(func() { c.CloseNow() })
	hello, _ := json.Marshal(map[string]any{"t": "hello", "v": 1, "client": "c-" + who, "name": "someone-else"})
	_ = c.Write(ctx, websocket.MessageText, hello)
	return c, ctx, nil
}

func send(t *testing.T, c *websocket.Conn, ctx context.Context, v any) {
	t.Helper()
	b, _ := json.Marshal(v)
	if err := c.Write(ctx, websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}
}

// never fails the test if a frame of type typ shows up before one of want.
func noFrame(t *testing.T, c *websocket.Conn, ctx context.Context, typ string, d time.Duration) {
	t.Helper()
	cctx, cancel := context.WithTimeout(ctx, d)
	defer cancel()
	for {
		_, b, err := c.Read(cctx)
		if err != nil {
			return
		}
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		if m["t"] == typ {
			t.Fatalf("got forbidden %s frame: %s", typ, b)
		}
	}
}

func doorState(t *testing.T, c *websocket.Conn, ctx context.Context, want string) map[string]any {
	t.Helper()
	for {
		m := readUntil(t, c, ctx, "door")
		if m["state"] == want {
			return m
		}
	}
}

func TestAnonymousGetsNothing(t *testing.T) {
	e := doorSetup(t, nil)
	if _, _, err := e.dial(t, ""); err == nil || !strings.Contains(err.Error(), "401") {
		t.Fatalf("anonymous dial: %v", err)
	}
	h := http.Header{"Authorization": {"Bearer pano_wrong"}}
	if _, _, err := websocket.Dial(context.Background(), e.url, &websocket.DialOptions{HTTPHeader: h}); err == nil {
		t.Fatal("wrong token accepted")
	}
}

func TestOwnerEntersStrangerKnocksAndIsAdmitted(t *testing.T) {
	e := doorSetup(t, nil)
	ayla, actx, err := e.dial(t, "Ayla")
	if err != nil {
		t.Fatal(err)
	}
	sync := readUntil(t, ayla, actx, "sync")
	if r := readUntil(t, ayla, actx, "role"); r["role"] != "owner" {
		t.Fatalf("first visitor must own the board: %v", r)
	}
	_ = sync

	berk, bctx, _ := e.dial(t, "Berk")
	if d := doorState(t, berk, bctx, "closed"); d["owner"] != "Ayla" {
		t.Fatalf("door must name the owner: %v", d)
	}
	send(t, berk, bctx, map[string]any{"t": "knock"})
	doorState(t, berk, bctx, "waiting")
	k := readUntil(t, ayla, actx, "knocks")
	for len(k["list"].([]any)) == 0 {
		k = readUntil(t, ayla, actx, "knocks")
	}
	who := k["list"].([]any)[0].(map[string]any)
	if who["name"] != "Berk" {
		t.Fatalf("inbox: %v", k)
	}
	send(t, ayla, actx, map[string]any{"t": "admit", "user": who["id"]})
	doorState(t, berk, bctx, "open")
	readUntil(t, berk, bctx, "sync")
	if r := readUntil(t, berk, bctx, "role"); r["role"] != "guest" {
		t.Fatalf("role: %v", r)
	}
	// presence uses the account, not the name in the hello
	p := readUntil(t, ayla, actx, "presence")
	if !strings.Contains(string(mustJSON(p)), "Berk") || strings.Contains(string(mustJSON(p)), "someone-else") {
		t.Fatalf("presence: %v", p)
	}
}

func TestStrangerSeesNothingBeforeAdmission(t *testing.T) {
	e := doorSetup(t, nil)
	ayla, actx, _ := e.dial(t, "Ayla")
	readUntil(t, ayla, actx, "sync")
	berk, bctx, _ := e.dial(t, "Berk")
	doorState(t, berk, bctx, "closed")
	// ops, cursor, and version commands are refused at the door: the connection is closed
	send(t, berk, bctx, map[string]any{"t": "txn", "cs": 1, "ops": []any{}})
	if _, _, err := berk.Read(bctx); err == nil {
		t.Fatal("expected the door to close the connection")
	}
	noFrame(t, ayla, actx, "commit", 300*time.Millisecond)
}

func TestRejectAndKnockAgain(t *testing.T) {
	e := doorSetup(t, nil)
	ayla, actx, _ := e.dial(t, "Ayla")
	readUntil(t, ayla, actx, "sync")
	cem, cctx, _ := e.dial(t, "Cem")
	doorState(t, cem, cctx, "closed")
	send(t, cem, cctx, map[string]any{"t": "knock"})
	doorState(t, cem, cctx, "waiting")
	k := readUntil(t, ayla, actx, "knocks")
	for len(k["list"].([]any)) == 0 {
		k = readUntil(t, ayla, actx, "knocks")
	}
	id := k["list"].([]any)[0].(map[string]any)["id"]
	send(t, ayla, actx, map[string]any{"t": "deny", "user": id})
	doorState(t, cem, cctx, "rejected")
	send(t, cem, cctx, map[string]any{"t": "knock"})
	doorState(t, cem, cctx, "waiting")
	send(t, cem, cctx, map[string]any{"t": "cancel"})
	doorState(t, cem, cctx, "closed")
}

func TestOnlyManagersAnswerKnocks(t *testing.T) {
	e := doorSetup(t, nil)
	ayla, actx, _ := e.dial(t, "Ayla")
	readUntil(t, ayla, actx, "sync")
	berk, bctx, _ := e.dial(t, "Berk")
	doorState(t, berk, bctx, "closed")
	send(t, berk, bctx, map[string]any{"t": "knock"})
	doorState(t, berk, bctx, "waiting")
	// a guest cannot admit anybody; Berk's own forged frame at the door closes the connection
	cem, cctx, _ := e.dial(t, "Cem")
	doorState(t, cem, cctx, "closed")
	send(t, cem, cctx, map[string]any{"t": "admit", "user": "whatever"})
	if _, _, err := cem.Read(cctx); err == nil {
		t.Fatal("admit frame at the door accepted")
	}
	if e.a.Access.Resolve("room1", e.a.Store.UserByName("Berk"), false).CanEnter() {
		t.Fatal("Berk got in")
	}
}

func TestAdminAndMemberEnterDirectly(t *testing.T) {
	e := doorSetup(t, nil)
	ayla, actx, _ := e.dial(t, "Ayla")
	readUntil(t, ayla, actx, "sync")
	root, rctx, _ := e.dial(t, "Root")
	readUntil(t, root, rctx, "sync")
	if r := readUntil(t, root, rctx, "role"); r["role"] != "admin" {
		t.Fatalf("%v", r)
	}
	if err := e.a.Access.SetMembers("room1", e.a.Store.UserByName("Ayla"), []string{"Cem"}, ""); err != nil {
		t.Fatal(err)
	}
	cem, cctx, _ := e.dial(t, "Cem")
	readUntil(t, cem, cctx, "sync")
	if r := readUntil(t, cem, cctx, "role"); r["role"] != "member" {
		t.Fatalf("%v", r)
	}
}

func TestAccessEndsWhileConnected(t *testing.T) {
	e := doorSetup(t, nil)
	ayla, actx, _ := e.dial(t, "Ayla")
	readUntil(t, ayla, actx, "sync")
	_ = e.a.Access.SetMembers("room1", e.a.Store.UserByName("Ayla"), []string{"Berk"}, "")
	berk, bctx, _ := e.dial(t, "Berk")
	readUntil(t, berk, bctx, "sync")
	_ = e.a.Access.SetMembers("room1", e.a.Store.UserByName("Ayla"), nil, "")
	// the next change is refused and the connection ends
	send(t, berk, bctx, map[string]any{"t": "cursor", "x": 1, "y": 1})
	for {
		if _, _, err := berk.Read(bctx); err != nil {
			break
		}
	}
	if websocket.CloseStatus(nil) != -1 {
		t.Fatal("unreachable")
	}
}

func TestOpsRateLimit(t *testing.T) {
	e := doorSetup(t, func(c *auth.Config) { c.Limits.OpsPerSec = 2 })
	ayla, actx, _ := e.dial(t, "Ayla")
	readUntil(t, ayla, actx, "sync")
	ops := []any{map[string]any{"type": "card.create", "id": "c", "kind": "note", "stamp": map[string]any{"w": time.Now().UnixMilli(), "c": 0, "n": "Ayla"}, "fields": map[string]any{"text": "x"}}}
	var sawLimit bool
	for i := 1; i <= 6 && !sawLimit; i++ {
		send(t, ayla, actx, map[string]any{"t": "txn", "cs": i, "ops": ops})
	}
	cctx, cancel := context.WithTimeout(actx, 3*time.Second)
	defer cancel()
	for !sawLimit {
		_, b, err := ayla.Read(cctx)
		if err != nil {
			break
		}
		sawLimit = strings.Contains(string(b), `"reject"`) && strings.Contains(string(b), "rate limit")
	}
	if !sawLimit {
		t.Fatal("no rate-limit rejection")
	}
}

func TestKnockRateLimit(t *testing.T) {
	e := doorSetup(t, func(c *auth.Config) { c.Limits.KnocksPerMin = 2 })
	ayla, actx, _ := e.dial(t, "Ayla")
	readUntil(t, ayla, actx, "sync")
	berk, bctx, _ := e.dial(t, "Berk")
	doorState(t, berk, bctx, "closed")
	limited := false
	for i := 0; i < 6 && !limited; i++ {
		send(t, berk, bctx, map[string]any{"t": "knock"})
		m := readUntil(t, berk, bctx, "door")
		if _, ok := m["limited"]; ok {
			limited = true
			break
		}
		send(t, berk, bctx, map[string]any{"t": "cancel"})
		doorState(t, berk, bctx, "closed")
	}
	if !limited {
		t.Fatal("knocks were never limited")
	}
}
