package board

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/pano-playground/server/internal/doc"
)

// simClient mirrors what the web client does: a confirmed replica fed by the
// server, a list of pending (unconfirmed) transactions, and an optimistic view
// = confirmed + pending. It runs in one goroutine; nothing is shared.
type simClient struct {
	id        string
	b         *Board
	rng       *rand.Rand
	cl        *Client
	confirmed *doc.State
	view      *doc.State
	pending   []pendingTxn
	nextCS    uint64
	nextID    int
	last      doc.Stamp // hybrid logical clock
	synced    bool
}

type pendingTxn struct {
	cs  uint64
	ops []doc.Op
}

func clone(s *doc.State) *doc.State {
	b, _ := s.Marshal()
	c := doc.NewState()
	_ = json.Unmarshal(b, c)
	c.Normalize()
	return c
}

func (c *simClient) tick() doc.Stamp {
	now := time.Now().UnixMilli()
	if now > c.last.Wall {
		c.last = doc.Stamp{Wall: now, Client: c.id}
	} else {
		c.last = doc.Stamp{Wall: c.last.Wall, Counter: c.last.Counter + 1, Client: c.id}
	}
	return c.last
}

func (c *simClient) observe(s doc.Stamp) {
	if c.last.Less(doc.Stamp{Wall: s.Wall, Counter: s.Counter, Client: c.id}) {
		c.last = doc.Stamp{Wall: s.Wall, Counter: s.Counter, Client: c.id}
	}
}

func (c *simClient) rebuildView() {
	c.view = clone(c.confirmed)
	for _, p := range c.pending {
		for _, op := range p.ops {
			c.view.Apply(op)
		}
	}
}

func (c *simClient) connect(since int64) {
	if c.cl != nil {
		c.b.Leave(c.cl)
	}
	c.cl = NewClient(c.id, c.id, 4096)
	c.b.Join(c.cl, since)
	for _, p := range c.pending { // resend everything not yet confirmed
		c.b.Submit(c.cl, p.cs, p.ops)
	}
}

func (c *simClient) drop(cs uint64) {
	for i, p := range c.pending {
		if p.cs == cs {
			c.pending = append(c.pending[:i], c.pending[i+1:]...)
			return
		}
	}
}

func (c *simClient) handle(raw []byte) {
	var m msg
	_ = json.Unmarshal(raw, &m)
	switch m.T {
	case "sync":
		if m.Mode == "snapshot" {
			m.State.Normalize()
			c.confirmed = m.State
			for _, p := range append([]pendingTxn(nil), c.pending...) {
				if p.cs <= c.confirmed.Clients[c.id].CS {
					c.drop(p.cs)
				}
			}
			c.rebuildView()
		} else {
			for _, cm := range m.Commits {
				c.applyCommit(cm)
			}
		}
		c.synced = true
	case "commit":
		c.applyCommit(*m.Commit)
	case "reject":
		c.drop(m.CS)
		c.rebuildView()
	case "ack":
		// Already applied - or rejected earlier with the reject lost to a reconnect
		// (the server only remembers the highest accepted cs). The sync message
		// before this ack put every accepted txn into confirmed, so rebuilding the
		// view is correct in both cases.
		c.drop(m.CS)
		c.rebuildView()
	}
}

func (c *simClient) applyCommit(cm doc.Commit) {
	if cm.Seq <= c.confirmed.Seq {
		return
	}
	if cm.Seq != c.confirmed.Seq+1 {
		panic(fmt.Sprintf("%s: gap, have %d got %d", c.id, c.confirmed.Seq, cm.Seq))
	}
	c.confirmed.ApplyCommit(cm)
	for _, op := range cm.Ops {
		c.observe(op.Stamp)
	}
	if cm.Client == c.id {
		c.drop(cm.CS)
	} else {
		for _, op := range cm.Ops {
			c.view.Apply(op) // merge into the optimistic view; LWW keeps our newer pending writes
		}
	}
}

func (c *simClient) pump() {
	for {
		select {
		case raw, ok := <-c.cl.Send:
			if !ok {
				c.connect(int64(c.confirmed.Seq)) // cut off: resync
				return
			}
			c.handle(raw)
		default:
			return
		}
	}
}

func (c *simClient) liveCards() []string {
	ids, _ := c.view.VisibleIDs()
	return ids
}

func (c *simClient) newID(prefix string) string {
	c.nextID++
	return fmt.Sprintf("%s-%s%d", c.id, prefix, c.nextID)
}

func (c *simClient) randomTxn() []doc.Op {
	cards := c.liveCards()
	_, edges := c.view.VisibleIDs()
	pick := func(xs []string) string { return xs[c.rng.Intn(len(xs))] }
	r := c.rng.Intn(100)
	switch {
	case len(cards) == 0 || r < 15:
		id := c.newID("c")
		ops := []doc.Op{{Type: doc.OpCardCreate, ID: id, Kind: "note", Stamp: c.tick(), Fields: map[string]json.RawMessage{"text": json.RawMessage(`"new"`), "pos": json.RawMessage(`{"x":0,"y":0}`)}}}
		if len(cards) > 0 && c.rng.Intn(2) == 0 { // card + edge together
			ops = append(ops, doc.Op{Type: doc.OpEdgeCreate, ID: c.newID("e"), From: id, To: pick(cards), Stamp: c.tick()})
		}
		return ops
	case r < 45:
		return []doc.Op{{Type: doc.OpCardSet, ID: pick(cards), Stamp: c.tick(), Fields: map[string]json.RawMessage{"pos": json.RawMessage(fmt.Sprintf(`{"x":%d,"y":%d}`, c.rng.Intn(500), c.rng.Intn(500)))}}}
	case r < 70:
		return []doc.Op{{Type: doc.OpCardSet, ID: pick(cards), Stamp: c.tick(), Fields: map[string]json.RawMessage{"text": json.RawMessage(fmt.Sprintf(`"%s-%d"`, c.id, c.rng.Intn(1000)))}}}
	case r < 80:
		return []doc.Op{{Type: doc.OpCardDelete, ID: pick(cards), Stamp: c.tick()}}
	case r < 90 && len(cards) >= 2:
		a, b := pick(cards), pick(cards)
		if a == b {
			return c.randomTxn()
		}
		return []doc.Op{{Type: doc.OpEdgeCreate, ID: c.newID("e"), From: a, To: b, Stamp: c.tick()}}
	case len(edges) > 0 && r < 95:
		return []doc.Op{{Type: doc.OpEdgeSet, ID: pick(edges), Stamp: c.tick(), Fields: map[string]json.RawMessage{"label": json.RawMessage(fmt.Sprintf(`"l%d"`, c.rng.Intn(9)))}}}
	case len(edges) > 0:
		return []doc.Op{{Type: doc.OpEdgeDelete, ID: pick(edges), Stamp: c.tick()}}
	}
	return []doc.Op{{Type: doc.OpCardSet, ID: pick(cards), Stamp: c.tick(), Fields: map[string]json.RawMessage{"title": json.RawMessage(`"t"`)}}}
}

func (c *simClient) step() {
	c.pump()
	switch r := c.rng.Intn(100); {
	case r < 3: // network drop, resume from last seq
		c.connect(int64(c.confirmed.Seq))
	case r < 4: // network drop with total memory loss of history: ask for a snapshot
		c.connect(-1)
	default:
		ops := c.randomTxn()
		c.nextCS++
		p := pendingTxn{cs: c.nextCS, ops: ops}
		c.pending = append(c.pending, p)
		for _, op := range ops {
			c.view.Apply(op) // optimistic
		}
		c.b.Submit(c.cl, p.cs, p.ops)
	}
	if c.rng.Intn(4) == 0 {
		time.Sleep(time.Duration(c.rng.Intn(300)) * time.Microsecond)
	}
}

func cardsEdges(s *doc.State) string {
	b, _ := json.Marshal(struct {
		C map[string]*doc.Card
		E map[string]*doc.Edge
	}{s.Cards, s.Edges})
	return string(b)
}

func runSim(t *testing.T, seed int64, nClients, steps int, cfg Config) {
	b := openBoard(t, cfg)
	clients := make([]*simClient, nClients)
	for i := range clients {
		c := &simClient{id: fmt.Sprintf("U%d", i), b: b, rng: rand.New(rand.NewSource(seed + int64(i))), confirmed: doc.NewState(), view: doc.NewState()}
		c.connect(-1)
		clients[i] = c
	}
	var wg sync.WaitGroup
	for _, c := range clients {
		wg.Add(1)
		go func(c *simClient) {
			defer wg.Done()
			for i := 0; i < steps; i++ {
				c.step()
			}
		}(c)
	}
	wg.Wait()

	// quiesce: everyone drains until nothing is pending and all reached the head
	deadline := time.Now().Add(10 * time.Second)
	for {
		var head uint64
		b.Inspect(func(st *doc.State) { head = st.Seq })
		done := true
		for _, c := range clients {
			c.pump()
			if len(c.pending) > 0 || c.confirmed.Seq != head {
				done = false
			}
		}
		if done {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("seed %d: did not quiesce", seed)
		}
		time.Sleep(2 * time.Millisecond)
	}

	var server string
	var serverSeq uint64
	b.Inspect(func(st *doc.State) { server = cardsEdges(st); serverSeq = st.Seq })
	for _, c := range clients {
		if got := cardsEdges(c.confirmed); got != server {
			t.Fatalf("seed %d: %s confirmed replica differs from server", seed, c.id)
		}
		if got := cardsEdges(c.view); got != server {
			t.Fatalf("seed %d: %s optimistic view differs from server: %s", seed, c.id, firstDiff(c.view, serverState(b)))
		}
	}
	// the recovered board from disk must equal it as well
	b.Close()
	b2 := openBoard(t, cfg)
	b2.Inspect(func(st *doc.State) {
		if cardsEdges(st) != server || st.Seq != serverSeq {
			t.Errorf("seed %d: restart differs", seed)
		}
	})
	cards, _ := clients[0].view.VisibleIDs()
	sort.Strings(cards)
	t.Logf("seed %d: %d clients, seq %d, %d live cards", seed, nClients, serverSeq, len(cards))
}

func TestConvergenceThreeClients(t *testing.T) {
	for seed := int64(1); seed <= 12; seed++ {
		cfg := testCfg(t.TempDir())
		cfg.SnapshotEvery = 40 // snapshots and log trims happen mid-run
		cfg.HistoryMax = 25    // small window: forces snapshot fallback sometimes
		runSim(t, seed*1000, 3, 250, cfg)
	}
}

func TestConvergenceTwoClientsHeavyConflict(t *testing.T) {
	for seed := int64(1); seed <= 8; seed++ {
		runSim(t, seed*77, 2, 300, testCfg(t.TempDir()))
	}
}

func serverState(b *Board) *doc.State {
	var s *doc.State
	b.Inspect(func(st *doc.State) { s = clone(st) })
	return s
}

func firstDiff(a, b *doc.State) string {
	for id, x := range a.Cards {
		y := b.Cards[id]
		xj, _ := json.Marshal(x)
		yj, _ := json.Marshal(y)
		if string(xj) != string(yj) {
			return fmt.Sprintf("card %s\n view   %s\n server %s", id, xj, yj)
		}
	}
	for id, x := range a.Edges {
		y := b.Edges[id]
		xj, _ := json.Marshal(x)
		yj, _ := json.Marshal(y)
		if string(xj) != string(yj) {
			return fmt.Sprintf("edge %s\n view   %s\n server %s", id, xj, yj)
		}
	}
	return "only in server"
}
