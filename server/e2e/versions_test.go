package e2e

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/pano-playground/server/internal/doc"
	"github.com/pano-playground/server/internal/vcs"
)

var rid atomic.Int64

// vc runs one version command over the connection and returns the reply.
func (c *conn) vc(t *testing.T, cmd string, args map[string]any) (data json.RawMessage, errCode string) {
	t.Helper()
	id := fmt.Sprint(rid.Add(1))
	b, _ := json.Marshal(map[string]any{"t": "vc", "rid": id, "cmd": cmd, "args": args})
	if err := c.c.Write(c.ctx, websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}
	for {
		_, raw, err := c.c.Read(c.ctx)
		if err != nil {
			t.Fatalf("waiting for %s: %v", cmd, err)
		}
		var m struct {
			T    string          `json:"t"`
			RID  string          `json:"rid"`
			Data json.RawMessage `json:"data"`
			Code string          `json:"code"`
		}
		if json.Unmarshal(raw, &m) == nil && m.RID == id && (m.T == "vc.ok" || m.T == "vc.err") {
			return m.Data, m.Code
		}
	}
}

func (c *conn) addCard(t *testing.T, client string, n int, text string) {
	t.Helper()
	ops := []doc.Op{{Type: doc.OpCardCreate, ID: fmt.Sprintf("%s-c%d", client, n), Kind: "note",
		Stamp:  doc.Stamp{Wall: time.Now().UnixMilli(), Counter: uint32(n), Client: client},
		Fields: map[string]json.RawMessage{"text": json.RawMessage(fmt.Sprintf("%q", text))}}}
	b, _ := json.Marshal(map[string]any{"t": "txn", "cs": n, "ops": ops})
	if err := c.c.Write(c.ctx, websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}
	c.until(t, "commit")
}

type entry struct {
	Hash    string `json:"hash"`
	Message string `json:"message"`
}

func (c *conn) log(t *testing.T) []entry {
	t.Helper()
	d, code := c.vc(t, "log", map[string]any{"limit": 200})
	if code != "" {
		t.Fatalf("log: %s", code)
	}
	var out []entry
	if err := json.Unmarshal(d, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// Commits, refs and branches must survive SIGKILL: every acknowledged commit
// is still in the log after restart, the history is intact (every object is
// readable and matches its hash), and a revert to an old commit still works.
// The last cycle kills the server while commit commands are in flight.
func TestKill9KeepsCommitsAndRefs(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "panod")
	if out, err := exec.Command("go", "build", "-o", bin, "../cmd/panod").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	data := t.TempDir()
	var acked []string // hashes the server confirmed, oldest first

	// cycle 0: build some history and a branch, then kill -9
	srv := start(t, bin, data, 1000)
	cn := connect(t, srv.addr, "cli0")
	cn.until(t, "sync")
	for i := 1; i <= 3; i++ {
		cn.addCard(t, "cli0", i, fmt.Sprintf("version %d", i))
		d, code := cn.vc(t, "commit", map[string]any{"message": fmt.Sprintf("v%d", i)})
		if code != "" {
			t.Fatalf("commit %d: %s", i, code)
		}
		var e entry
		_ = json.Unmarshal(d, &e)
		acked = append(acked, e.Hash)
	}
	if _, code := cn.vc(t, "branch.create", map[string]any{"name": "dal"}); code != "" {
		t.Fatalf("branch.create: %s", code)
	}
	srv.kill9()

	// cycle 1: everything is there, a revert to v1 works, then kill again
	srv = start(t, bin, data, 1000)
	cn = connect(t, srv.addr, "cli1")
	cn.until(t, "sync")
	lg := cn.log(t)
	if len(lg) != 3 || lg[0].Hash != acked[2] || lg[2].Hash != acked[0] {
		t.Fatalf("log after kill -9: %+v, acknowledged %v", lg, acked)
	}
	d, _ := cn.vc(t, "branch.list", nil)
	var branches []struct{ Name, Head string }
	_ = json.Unmarshal(d, &branches)
	if len(branches) != 2 || branches[0].Head != acked[2] || branches[1].Name != "dal" || branches[1].Head == "" {
		t.Fatalf("branches after kill -9: %+v", branches)
	}
	if _, code := cn.vc(t, "revert", map[string]any{"to": acked[0]}); code != "" {
		t.Fatalf("revert after restart: %s", code)
	}
	if lg = cn.log(t); len(lg) != 4 {
		t.Fatalf("revert should add one commit, log has %d", len(lg))
	}
	acked = append(acked, lg[0].Hash)
	srv.kill9()

	// cycle 2: commit as fast as possible and kill in the middle
	srv = start(t, bin, data, 1000)
	cn = connect(t, srv.addr, "cli2")
	cn.until(t, "sync")
	done := make(chan []string)
	go func() {
		var got []string
		defer func() { done <- got }()
		for i := 1; ; i++ {
			b, _ := json.Marshal(map[string]any{"t": "vc", "rid": fmt.Sprintf("x%d", i), "cmd": "commit", "args": map[string]any{"message": fmt.Sprintf("race %d", i)}})
			if cn.c.Write(cn.ctx, websocket.MessageText, b) != nil {
				return
			}
			for {
				_, raw, err := cn.c.Read(cn.ctx)
				if err != nil {
					return
				}
				var m struct {
					T    string `json:"t"`
					RID  string `json:"rid"`
					Data entry  `json:"data"`
				}
				if json.Unmarshal(raw, &m) == nil && m.T == "vc.ok" && m.RID == fmt.Sprintf("x%d", i) {
					got = append(got, m.Data.Hash)
					break
				}
			}
		}
	}()
	time.Sleep(300 * time.Millisecond)
	srv.kill9()
	acked = append(acked, <-done...)

	// the repository on disk, opened without the server
	repo, err := vcs.OpenRepo(filepath.Join(data, "crash"), false)
	if err != nil {
		t.Fatal(err)
	}
	n, err := repo.Fsck()
	if err != nil {
		t.Fatalf("fsck after kill -9 (%d objects checked): %v", n, err)
	}
	head, err := repo.Refs.Get("main")
	if err != nil || head == "" {
		t.Fatalf("main ref: %q %v", head, err)
	}
	have, err := repo.Ancestors(head)
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range acked {
		if _, ok := have[vcs.Hash(h)]; !ok {
			t.Fatalf("acknowledged commit %s is missing from history", h[:8])
		}
	}
	t.Logf("%d acknowledged commits, %d in history, %d objects verified", len(acked), len(have), n)
}
