// Test helpers: an in-memory socket and a small server model with manual
// delivery, so tests control exactly which message arrives when.
import { applyCommit, applyOp, cardAlive, cloneState, emptyState } from './doc';
import type { SocketLike } from './client';
import type { Commit, Op, State } from './types';

export class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  up: string[] = []; // client -> server, not delivered yet
  down: string[] = []; // server -> client, not delivered yet
  clientId = '';
  helloDone = false;

  send(d: string) {
    this.up.push(d);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.up = [];
    this.down = [];
    this.onclose?.();
  }
  open() {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    this.onopen?.();
  }
  deliverDown() {
    const m = this.down.shift();
    if (m !== undefined && this.readyState === 1) this.onmessage?.({ data: m });
  }
}

export class FakeServer {
  state: State = emptyState();
  history: Commit[] = [];
  conns: FakeSocket[] = [];
  caps: string[] = [];
  constructor(private historyMax = 1000) {}

  connect(): FakeSocket {
    const s = new FakeSocket();
    this.conns.push(s);
    return s;
  }

  private push(c: FakeSocket, m: unknown) {
    if (c.readyState === 1) c.down.push(JSON.stringify(m));
  }

  /** Processes the oldest frame the client sent on this socket. */
  deliverUp(c: FakeSocket) {
    const raw = c.up.shift();
    if (raw === undefined || c.readyState !== 1) return;
    const m = JSON.parse(raw);
    if (m.t === 'hello') {
      c.clientId = m.client;
      c.helloDone = true;
      const head = this.state.seq;
      const first = this.history.length ? this.history[0].seq : head + 1;
      if (m.since !== null && m.since >= first - 1 && m.since <= head) {
        this.push(c, { t: 'sync', v: 1, mode: 'delta', seq: head, you: m.client, commits: this.history.filter((x) => x.seq > m.since), caps: this.caps });
      } else {
        this.push(c, { t: 'sync', v: 1, mode: 'snapshot', seq: head, you: m.client, state: cloneState(this.state), caps: this.caps });
      }
    } else if (m.t === 'txn' && c.helloDone) {
      this.txn(c, m.cs, m.ops);
    }
  }

  private txn(c: FakeSocket, cs: number, ops: Op[]) {
    if (cs <= (this.state.clients[c.clientId]?.cs ?? 0)) return this.push(c, { t: 'ack', cs, dup: true });
    const trial = cloneState(this.state);
    for (const op of ops) {
      const err = this.check(trial, op);
      if (err) return this.push(c, { t: 'reject', cs, reason: err });
      applyOp(trial, op);
    }
    const commit: Commit = { seq: this.state.seq + 1, client: c.clientId, cs, at: 0, ops };
    applyCommit(this.state, commit);
    this.history.push(commit);
    if (this.history.length > this.historyMax) this.history.shift();
    for (const x of this.conns) if (x.helloDone) this.push(x, { t: 'commit', commit });
  }

  /** A commit the server makes itself (revert, merge), e.g. card.yreset; no client sent it. */
  serverCommit(ops: Op[]) {
    const commit: Commit = { seq: this.state.seq + 1, client: '$server', cs: 0, at: 0, ops };
    applyCommit(this.state, commit);
    this.history.push(commit);
    for (const x of this.conns) if (x.helloDone) this.push(x, { t: 'commit', commit });
  }

  private check(st: State, op: Op): string | null {
    switch (op.type) {
      case 'card.create':
        return st.cards[op.id] ? 'card id already used' : null;
      case 'card.yupdate':
        return this.caps.includes('ytext') && st.cards[op.id] ? null : 'unknown card';
      case 'card.set':
      case 'card.delete':
        return st.cards[op.id] ? null : 'unknown card';
      case 'edge.create':
        if (st.edges[op.id]) return 'edge id already used';
        return cardAlive(st, op.from ?? '') && cardAlive(st, op.to ?? '') ? null : 'edge end is missing or deleted';
      case 'edge.set':
      case 'edge.delete':
        return st.edges[op.id] ? null : 'unknown edge';
      default:
        return 'unknown op type'; // restore ops are server-only
    }
  }
}
