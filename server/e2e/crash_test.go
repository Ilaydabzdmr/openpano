// Package e2e holds tests that run the real server binary.
package e2e

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/pano-playground/server/internal/doc"
)

func freeAddr(t *testing.T) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().String()
}

type server struct {
	cmd  *exec.Cmd
	addr string
}

func start(t *testing.T, bin, data string, snapEvery int) *server {
	t.Helper()
	addr := freeAddr(t)
	cmd := exec.Command(bin, "-addr", addr, "-data", data, "-grpc-addr", "", "-open-registration", "-snapshot-every", fmt.Sprint(snapEvery))
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		if r, err := http.Get("http://" + addr + "/healthz"); err == nil {
			r.Body.Close()
			return &server{cmd, addr}
		}
		time.Sleep(50 * time.Millisecond)
	}
	cmd.Process.Kill()
	t.Fatal("server did not start")
	return nil
}

func (s *server) kill9() {
	_ = s.cmd.Process.Signal(syscall.SIGKILL)
	_, _ = s.cmd.Process.Wait()
}

type conn struct {
	c   *websocket.Conn
	ctx context.Context
}

func connect(t *testing.T, addr, client string) *conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	c, _, err := websocket.Dial(ctx, "ws://"+addr+"/ws?board=crash", &websocket.DialOptions{HTTPHeader: http.Header{"Cookie": {signIn(t, addr)}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.CloseNow() })
	hello, _ := json.Marshal(map[string]any{"t": "hello", "v": 1, "client": client, "name": client})
	if err := c.Write(ctx, websocket.MessageText, hello); err != nil {
		t.Fatal(err)
	}
	return &conn{c, ctx}
}

// signIn gives the cookie of the test account: the first run creates it (and it becomes the
// administrator, so the board's door is open to it), later runs sign in again after a restart.
func signIn(t *testing.T, addr string) string {
	t.Helper()
	body := `{"username":"tester","password":"tester-pass-1"}`
	for _, path := range []string{"/api/auth/register", "/api/auth/login"} {
		r, err := http.Post("http://"+addr+path, "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		if r.StatusCode == http.StatusOK || r.StatusCode == http.StatusCreated {
			for _, c := range r.Cookies() {
				return c.Name + "=" + c.Value
			}
		}
	}
	t.Fatal("could not sign in")
	return ""
}

type frame struct {
	T      string      `json:"t"`
	Mode   string      `json:"mode"`
	State  *doc.State  `json:"state"`
	Commit *doc.Commit `json:"commit"`
	Reason string      `json:"reason"`
}

func (c *conn) until(t *testing.T, typ string) frame {
	t.Helper()
	for {
		_, b, err := c.c.Read(c.ctx)
		if err != nil {
			t.Fatalf("waiting for %s: %v", typ, err)
		}
		var f frame
		if err := json.Unmarshal(b, &f); err != nil {
			t.Fatal(err)
		}
		if f.T == typ {
			return f
		}
	}
}

func cardsEdges(s *doc.State) string {
	b, _ := json.Marshal(struct {
		C map[string]*doc.Card
		E map[string]*doc.Edge
	}{s.Cards, s.Edges})
	return string(b)
}

func txnFor(client string, n int, rng *rand.Rand, known []string) []doc.Op {
	st := func() doc.Stamp { return doc.Stamp{Wall: time.Now().UnixMilli(), Counter: uint32(n), Client: client} }
	id := fmt.Sprintf("%s-c%d", client, n)
	ops := []doc.Op{{Type: doc.OpCardCreate, ID: id, Kind: "note", Stamp: st(), Fields: map[string]json.RawMessage{"text": json.RawMessage(fmt.Sprintf(`"card %d"`, n))}}}
	if len(known) > 0 && rng.Intn(3) == 0 {
		ops = append(ops, doc.Op{Type: doc.OpCardSet, ID: known[rng.Intn(len(known))], Stamp: st(), Fields: map[string]json.RawMessage{"pos": json.RawMessage(fmt.Sprintf(`{"x":%d,"y":%d}`, n, n))}})
	}
	return ops
}

// A client writes through the real server and the process is killed with
// SIGKILL while a transaction is in flight. After restart the board must hold
// every acknowledged transaction, and the in-flight one either entirely or not
// at all. Repeated for several crash cycles, with snapshots happening along
// the way (every 7 commits).
func TestKill9Recovery(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "panod")
	if out, err := exec.Command("go", "build", "-o", bin, "../cmd/panod").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	data := t.TempDir()
	rng := rand.New(rand.NewSource(time.Now().UnixNano()))
	local := doc.NewState() // what we know was acknowledged
	var ids []string

	for cycle := 0; cycle < 5; cycle++ {
		srv := start(t, bin, data, 7)
		client := fmt.Sprintf("cli%d", cycle)
		cn := connect(t, srv.addr, client)
		sync := cn.until(t, "sync")
		sync.State.Normalize()

		// 1. what the restarted server holds must equal what we saw acknowledged,
		//    or that plus the single transaction that was in flight before the kill
		if cycle > 0 {
			got := cardsEdges(sync.State)
			if got != cardsEdges(local) {
				// accept "local + the in-flight txn"
				withInflight := doc.NewState()
				b, _ := local.Marshal()
				_ = json.Unmarshal(b, withInflight)
				withInflight.Normalize()
				for _, op := range inflight {
					withInflight.Apply(op)
				}
				if got != cardsEdges(withInflight) {
					t.Fatalf("cycle %d: recovered state is neither the acknowledged state nor acknowledged+inflight\n got  %.400s\n want %.400s", cycle, got, cardsEdges(local))
				}
				t.Logf("cycle %d: in-flight transaction had reached the log (kept whole)", cycle)
			} else {
				t.Logf("cycle %d: in-flight transaction was lost cleanly", cycle)
			}
		}
		local = sync.State
		ids = ids[:0]
		for id, c := range local.Cards {
			if c.Deleted == nil {
				ids = append(ids, id)
			}
		}

		// 2. write a random number of acknowledged txns, then kill during the next one
		n := 10 + rng.Intn(30)
		for i := 1; i <= n; i++ {
			ops := txnFor(client, i, rng, ids)
			body, _ := json.Marshal(map[string]any{"t": "txn", "cs": i, "ops": ops})
			if err := cn.c.Write(cn.ctx, websocket.MessageText, body); err != nil {
				t.Fatal(err)
			}
			f := cn.until(t, "commit")
			if f.Commit.Client != client {
				continue
			}
			local.ApplyCommit(*f.Commit)
			ids = append(ids, ops[0].ID)
		}
		inflight = txnFor(client, n+1, rng, ids)
		body, _ := json.Marshal(map[string]any{"t": "txn", "cs": n + 1, "ops": inflight})
		_ = cn.c.Write(cn.ctx, websocket.MessageText, body)
		time.Sleep(time.Duration(rng.Intn(3)) * time.Millisecond)
		srv.kill9()
	}
}

var inflight []doc.Op
