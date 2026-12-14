import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardClient } from './client';
import { cardAlive, viewOf } from './doc';
import { FakeServer, type FakeSocket } from './fake';

// Fake timers also freeze Date.now(), which keeps stamps deterministic.
beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => void vi.useRealTimers());

const make = (server: FakeServer, id: string, throttleMs = 60) => {
  let sock!: FakeSocket;
  const client = new BoardClient({
    url: 'ws://x',
    clientId: id,
    name: id,
    throttleMs,
    socketFactory: () => (sock = server.connect()),
  });
  client.connect();
  return { client, sock: () => sock };
};

/** Delivers everything in both directions until quiet. */
const settle = (server: FakeServer) => {
  for (let i = 0; i < 1000; i++) {
    let moved = false;
    for (const c of server.conns) {
      if (c.readyState === 0) (c.open(), (moved = true));
      if (c.up.length) (server.deliverUp(c), (moved = true));
      if (c.down.length) (c.deliverDown(), (moved = true));
    }
    if (!moved) return;
  }
  throw new Error('did not settle');
};

describe('optimistic apply and acknowledgement', () => {
  it('shows a new card at once and keeps it once confirmed', () => {
    const server = new FakeServer();
    const a = make(server, 'A');
    settle(server);
    const id = a.client.createCard('note', { text: 'hi', pos: { x: 1, y: 2 } });
    expect(viewOf(a.client.getView()).cards[id].fields.text).toBe('hi'); // before any network
    expect(a.client.pendingCount).toBe(1);
    expect(a.client.getConfirmed().cards[id]).toBeUndefined();
    settle(server);
    expect(a.client.pendingCount).toBe(0);
    expect(viewOf(a.client.getConfirmed())).toEqual(viewOf(server.state));
  });

  it('merges a remote move into the view without losing our own newer edit', () => {
    const server = new FakeServer();
    const a = make(server, 'A');
    const b = make(server, 'B');
    settle(server);
    const id = a.client.createCard('note', { text: 't0', pos: { x: 0, y: 0 } });
    settle(server);
    vi.advanceTimersByTime(10);
    b.client.setFields(id, { pos: { x: 9, y: 9 } }); // B moves
    vi.advanceTimersByTime(10);
    a.client.setFields(id, { text: 'edited by A' }); // A edits, before hearing about the move
    settle(server);
    for (const c of [a, b]) {
      expect(viewOf(c.client.getView()).cards[id].fields).toEqual({ text: 'edited by A', pos: { x: 9, y: 9 } });
    }
  });
});

describe('delete versus edit', () => {
  it('a delete and a concurrent edit leave the card deleted on both sides', () => {
    const server = new FakeServer();
    const a = make(server, 'A');
    const b = make(server, 'B');
    settle(server);
    const id = a.client.createCard('note', { text: 'x' });
    settle(server);
    a.client.deleteCard(id);
    vi.advanceTimersByTime(5);
    b.client.setFields(id, { text: 'edit after delete, not yet seen' });
    settle(server);
    for (const c of [a, b, { client: { getView: () => server.state } }]) {
      expect(cardAlive(c.client.getView(), id)).toBe(false);
    }
  });
});

describe('rejection and atomicity', () => {
  it('rolls back a whole transaction when the server rejects one op', () => {
    const server = new FakeServer();
    const a = make(server, 'A');
    const b = make(server, 'B');
    settle(server);
    const target = a.client.createCard('note', {});
    settle(server);
    // B deletes the card; A is cut off and does not hear about it.
    a.sock().close();
    b.client.deleteCard(target);
    settle(server);
    // While offline A adds a card linked to the card it still sees. Card and edge are one transaction.
    const before = viewOf(a.client.getView());
    const { card, edge } = a.client.createCardLinked('note', { text: 'orphan' }, target);
    expect(viewOf(a.client.getView()).cards[card]).toBeDefined(); // optimistic
    vi.advanceTimersByTime(10_000);
    settle(server);
    const after = viewOf(a.client.getView());
    expect(after.cards[card]).toBeUndefined(); // the card went away together with its edge
    expect(after.edges[edge]).toBeUndefined();
    expect(after.cards[target]).toBeUndefined(); // and A learned about the delete
    expect(before.cards[target]).toBeDefined();
    expect(a.client.lastReject).toMatch(/edge end/);
    expect(viewOf(server.state).cards[card]).toBeUndefined();
  });
});

describe('throttling', () => {
  it('sends few position ops while dragging, and the exact final value on release', () => {
    const server = new FakeServer();
    const a = make(server, 'A');
    settle(server);
    const id = a.client.createCard('note', { pos: { x: 0, y: 0 } });
    settle(server);
    const base = server.state.seq;
    for (let i = 1; i <= 100; i++) {
      a.client.update(id, { pos: { x: i, y: i } });
      vi.advanceTimersByTime(8); // ~125 events per second
      settle(server);
    }
    a.client.update(id, { pos: { x: 500, y: 500 } });
    a.client.flush();
    settle(server);
    const sent = server.state.seq - base;
    expect(sent).toBeLessThan(25); // 800 ms of dragging at one op per 60 ms, not 101
    expect(sent).toBeGreaterThan(5);
    expect(viewOf(server.state).cards[id].fields.pos).toEqual({ x: 500, y: 500 });
  });

  it('applies the drag locally right away', () => {
    const server = new FakeServer();
    const a = make(server, 'A');
    settle(server);
    const id = a.client.createCard('note', { pos: { x: 0, y: 0 } });
    settle(server);
    a.client.update(id, { pos: { x: 7, y: 7 } });
    expect(viewOf(a.client.getView()).cards[id].fields.pos).toEqual({ x: 7, y: 7 });
  });
});

describe('reconnect and resync', () => {
  it('resends unconfirmed work after a drop and does not apply it twice', () => {
    const server = new FakeServer();
    const a = make(server, 'A');
    settle(server);
    a.client.createCard('note', { text: 'one' });
    // the frame reaches the server, the answer is lost with the connection
    server.deliverUp(a.sock());
    a.sock().close();
    a.client.createCard('note', { text: 'two' }); // made while offline
    vi.advanceTimersByTime(10_000); // reconnect timer fires
    settle(server);
    expect(server.state.seq).toBe(2); // not 3: "one" was recognised as applied
    expect(Object.keys(server.state.cards)).toHaveLength(2);
    expect(a.client.pendingCount).toBe(0);
    expect(viewOf(a.client.getView())).toEqual(viewOf(server.state));
  });

  it('catches up with a delta when it missed commits while offline', () => {
    const server = new FakeServer();
    const a = make(server, 'A');
    const b = make(server, 'B');
    settle(server);
    a.sock().close();
    for (let i = 0; i < 3; i++) b.client.createCard('note', { text: `b${i}` });
    settle(server);
    vi.advanceTimersByTime(10_000);
    settle(server);
    expect(a.client.getConfirmed().seq).toBe(3);
    expect(viewOf(a.client.getView())).toEqual(viewOf(server.state));
  });

  it('falls back to a snapshot when the server no longer has the history', () => {
    const server = new FakeServer(2); // remembers only 2 commits
    const a = make(server, 'A');
    const b = make(server, 'B');
    settle(server);
    a.sock().close();
    for (let i = 0; i < 6; i++) b.client.createCard('note', { text: `b${i}` });
    settle(server);
    vi.advanceTimersByTime(10_000);
    settle(server);
    expect(viewOf(a.client.getView())).toEqual(viewOf(server.state));
    expect(a.client.getConfirmed().seq).toBe(6);
  });

  it('a reject that was lost in a reconnect still removes the card', () => {
    const server = new FakeServer();
    const b = make(server, 'B');
    const c = make(server, 'C');
    settle(server);
    const target = b.client.createCard('note', {});
    settle(server);
    b.client.deleteCard(target);
    server.deliverUp(b.sock()); // server knows about the delete, C does not
    c.client.createCardLinked('note', { text: 'doomed' }, target);
    server.deliverUp(c.sock()); // rejected: the answer is queued ...
    c.client.createCard('note', { text: 'fine' });
    server.deliverUp(c.sock()); // ... and a later transaction is accepted (cs 2)
    c.sock().close(); // the queued reject never arrives
    vi.advanceTimersByTime(10_000);
    settle(server);
    const texts = Object.values(viewOf(c.client.getView()).cards).map((x) => x.fields.text);
    expect(texts).toContain('fine');
    expect(texts).not.toContain('doomed'); // resend of cs 1 was answered "duplicate"; the view was rebuilt
    expect(viewOf(c.client.getView())).toEqual(viewOf(server.state));
  });
});

// ---------------- randomised convergence ----------------

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('three clients converge under random delays, drops and conflicts', () => {
  for (let seed = 1; seed <= 25; seed++) {
    it(`seed ${seed}`, () => {
      const rand = rng(seed);
      const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
      const server = new FakeServer(seed % 3 === 0 ? 8 : 1000);
      const clients = ['A', 'B', 'C'].map((id) => make(server, id));

      for (let step = 0; step < 700; step++) {
        const r = rand();
        const cl = pick(clients);
        const view = cl.client.getView();
        const live = Object.values(view.cards).filter((c) => !c.deleted).map((c) => c.id);
        if (r < 0.35) {
          const k = rand();
          if (live.length === 0 || k < 0.2) cl.client.createCard('note', { text: 'n', pos: { x: 0, y: 0 } });
          else if (k < 0.45) cl.client.update(pick(live), { pos: { x: Math.floor(rand() * 900), y: Math.floor(rand() * 900) } });
          else if (k < 0.65) cl.client.update(pick(live), { text: `${cl.client.clientId}${Math.floor(rand() * 99)}` });
          else if (k < 0.75) cl.client.deleteCard(pick(live));
          else if (k < 0.85 && live.length > 1) {
            const a = pick(live);
            const b = pick(live);
            if (a !== b) cl.client.createEdge(a, b);
          } else if (k < 0.92) cl.client.createCardLinked('todo', { title: 'x', items: [] }, live.length ? pick(live) : 'nope');
          else {
            const edges = Object.values(view.edges).filter((e) => !e.deleted);
            if (edges.length) cl.client.deleteEdge(pick(edges).id);
          }
        } else if (r < 0.75) {
          const c = pick(server.conns);
          if (rand() < 0.5) server.deliverUp(c);
          else c.deliverDown();
        } else if (r < 0.82) {
          for (const c of server.conns) c.open();
        } else if (r < 0.85) {
          pick(clients).sock().close(); // network drop
        } else if (r < 0.95) {
          vi.advanceTimersByTime(Math.floor(rand() * 200));
        } else {
          pick(clients).client.flush();
        }
      }

      for (let i = 0; i < 50; i++) {
        vi.advanceTimersByTime(6000);
        settle(server);
      }
      const want = viewOf(server.state);
      for (const c of clients) {
        expect(c.client.status).toBe('online');
        expect(c.client.pendingCount).toBe(0);
        expect(viewOf(c.client.getConfirmed())).toEqual(want);
        expect(viewOf(c.client.getView())).toEqual(want);
        expect(c.client.getConfirmed().seq).toBe(server.state.seq);
      }
      expect(server.state.seq).toBeGreaterThan(30); // the run did real work
    });
  }
});
