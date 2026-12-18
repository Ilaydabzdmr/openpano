// BoardClient: the whole client side of the sync protocol, without any UI.
//
//   confirmed  what the server has told us (snapshot + commits, in seq order)
//   pending    our transactions the server has not answered yet
//   view       confirmed + pending, what the user sees (optimistic)
//
// Because every field write carries its own stamp and merges by last-writer-wins,
// a remote op can be merged straight into the view without re-basing our pending
// work: our newer writes keep winning. The view is only rebuilt from scratch in
// the rare cases where a pending transaction disappears without being applied
// (rejected, or recognised as a duplicate after a reconnect).
import * as Y from 'yjs';
import { applyCommit, applyOp, cloneState, emptyState } from './doc';
import { Clock } from './hlc';
import { VcError, type Commit, type DoorState, type Knock, type Role, type Op, type Peer, type ServerMsg, type Stamp, type State, type VcEvent } from './types';

export const PROTOCOL_VERSION = 1;

const REMOTE = 'remote';
const toB64 = (u: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin);
};
const fromB64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
// a broken update from the server must not break the page
const applyY = (d: Y.Doc, b64: string) => {
  try {
    Y.applyUpdate(d, fromB64(b64), REMOTE);
  } catch {
    /* skip it */
  }
};

export type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
};

export type OpDraft = Omit<Op, 'stamp'>;
export type Status = 'connecting' | 'online' | 'offline';
export type Cursor = { x: number; y: number };

export type ClientOptions = {
  url: string;
  clientId: string;
  name: string;
  now?: () => number;
  socketFactory?: (url: string) => SocketLike;
  /** Minimum gap between two coalesced writes (dragging, typing). */
  throttleMs?: number;
  cursorMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  onReject?: (reason: string) => void;
};

type Pending = { cs: number; ops: Op[]; sentGen: number };

export const randomId = (prefix = ''): string => prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 20);

export class BoardClient {
  readonly clientId: string;
  readonly name: string;
  status: Status = 'connecting';
  peers: Peer[] = [];
  /** Door of the board: 'open' once the server let us in (or at once for owner, admin and members). */
  door: DoorState | 'connecting' = 'connecting';
  doorOwner = '';
  /** Seconds until we may knock again, when the server's knock limit was hit. */
  doorLimited = 0;
  role: Role | null = null;
  /** Account id of this connection (the server decides it, not the hello). */
  userId = '';
  /** People waiting outside; only the owner and admins receive this. */
  knocks: Knock[] = [];
  cursors = new Map<string, Cursor>();
  docVersion = 0;
  ephVersion = 0;
  lastReject: string | null = null;
  /** Optional server features from the last sync message (e.g. 'vc'). */
  caps: string[] = [];

  private opt: Required<Omit<ClientOptions, 'onReject'>> & Pick<ClientOptions, 'onReject'>;
  private clock: Clock;
  private confirmed: State = emptyState();
  private view: State = emptyState();
  private pending: Pending[] = [];
  private nextCS = 1;
  private ws: SocketLike | null = null;
  private gen = 0;
  private hasSynced = false;
  private stopped = false;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private docSubs = new Set<() => void>();
  private ephSubs = new Set<() => void>();
  private coalesced = new Map<string, Record<string, unknown>>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFlush = 0;
  private cursorTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCursor = 0;
  private cursorPending: Cursor | null | undefined;
  private ydocs = new Map<string, Y.Doc>();
  private yResetSubs = new Map<string, Set<() => void>>();
  private vcWaiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private nextRid = 1;

  constructor(o: ClientOptions) {
    this.opt = {
      now: Date.now,
      socketFactory: (url) => new WebSocket(url) as unknown as SocketLike,
      throttleMs: 60,
      cursorMs: 50,
      reconnectBaseMs: 400,
      reconnectMaxMs: 5000,
      ...o,
    };
    this.clientId = o.clientId;
    this.name = o.name;
    this.clock = new Clock(o.clientId, this.opt.now);
  }

  // ---- subscriptions (for useSyncExternalStore) ----

  subscribeDoc = (fn: () => void) => {
    this.docSubs.add(fn);
    return () => void this.docSubs.delete(fn);
  };
  subscribeEphemeral = (fn: () => void) => {
    this.ephSubs.add(fn);
    return () => void this.ephSubs.delete(fn);
  };
  getDocVersion = () => this.docVersion;
  getEphVersion = () => this.ephVersion;
  private bumpDoc() {
    this.docVersion++;
    this.docSubs.forEach((f) => f());
  }
  private bumpEph() {
    this.ephVersion++;
    this.ephSubs.forEach((f) => f());
  }

  // ---- reading ----

  /** The optimistic state. Mutated in place: re-read it when docVersion changes. */
  getView(): State {
    return this.view;
  }
  getConfirmed(): State {
    return this.confirmed;
  }
  get pendingCount(): number {
    return this.pending.length;
  }

  // ---- connection ----

  connect(): void {
    this.stopped = false;
    this.setStatus('connecting');
    const ws = this.opt.socketFactory(this.opt.url);
    this.ws = ws;
    const myGen = ++this.gen;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.rawSend({ t: 'hello', v: PROTOCOL_VERSION, client: this.clientId, name: this.name, since: this.hasSynced ? this.confirmed.seq : null });
      // The server handles our hello before these, so duplicates are recognised.
      for (const p of this.pending) this.sendPending(p, myGen);
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.handle(JSON.parse(String(ev.data)) as ServerMsg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failVc('offline', 'connection lost');
      this.setStatus('offline');
      this.door = 'connecting';
      this.role = null;
      this.knocks = [];
      this.peers = [];
      this.cursors.clear();
      this.bumpEph();
      if (!this.stopped) this.scheduleReconnect();
    };
    ws.onerror = () => {};
  }

  close(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.cursorTimer) clearTimeout(this.cursorTimer);
    this.flushTimer = this.cursorTimer = this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.failVc('offline', 'connection closed');
    this.setStatus('offline');
  }

  // ---- door ----

  /** Knock on the door; the owner (or an admin) answers from their inbox. */
  knock(): void {
    this.rawSend({ t: 'knock' });
  }
  /** Take the knock back. */
  cancelKnock(): void {
    this.rawSend({ t: 'cancel' });
  }
  /** Owner or admin: let someone in / turn them away. */
  admit(user: string): void {
    this.rawSend({ t: 'admit', user });
  }
  deny(user: string): void {
    this.rawSend({ t: 'deny', user });
  }
  /** True once the board has been shown at least once (a later drop keeps showing it). */
  get everSynced(): boolean {
    return this.hasSynced;
  }
  get canManage(): boolean {
    return this.role === 'owner' || this.role === 'admin';
  }

  private scheduleReconnect() {
    const wait = Math.min(this.opt.reconnectMaxMs, this.opt.reconnectBaseMs * 2 ** this.retry++);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped) this.connect();
    }, wait * (0.7 + Math.random() * 0.6));
  }

  private setStatus(s: Status) {
    if (this.status === s) return;
    this.status = s;
    this.bumpEph();
  }

  private rawSend(o: unknown) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o));
  }

  private sendPending(p: Pending, gen: number) {
    if (this.ws && this.ws.readyState === 1 && p.sentGen !== gen) {
      p.sentGen = gen;
      this.rawSend({ t: 'txn', cs: p.cs, ops: p.ops });
    }
  }

  // ---- server messages ----

  private handle(m: ServerMsg) {
    switch (m.t) {
      case 'sync':
        this.caps = m.caps ?? [];
        if (this.vcEventSubs.size) for (const fn of [...this.vcEventSubs]) fn({ board: '', kind: 'resync' });
        if (m.mode === 'snapshot') {
          const st = m.state;
          st.cards ??= {};
          st.edges ??= {};
          st.clients ??= {};
          this.confirmed = st;
          this.observeState(st);
          const mine = st.clients[this.clientId]?.cs ?? 0;
          this.pending = this.pending.filter((p) => p.cs > mine);
          for (const id of [...this.ydocs.keys()]) this.syncYDoc(id);
          this.rebuildView();
        } else {
          for (const c of m.commits ?? []) this.applyConfirmed(c);
        }
        this.hasSynced = true;
        this.door = 'open';
        this.retry = 0;
        this.setStatus('online');
        this.bumpDoc();
        return;
      case 'commit':
        this.applyConfirmed(m.commit);
        this.bumpDoc();
        return;
      case 'reject':
        this.lastReject = m.reason;
        this.opt.onReject?.(m.reason);
        this.pending = this.pending.filter((p) => p.cs !== m.cs);
        this.rebuildView();
        this.bumpDoc();
        return;
      case 'ack':
        // Duplicate: either already applied (it reached `confirmed` in the sync that
        // preceded this ack) or rejected earlier with the answer lost in a reconnect.
        this.pending = this.pending.filter((p) => p.cs !== m.cs);
        this.rebuildView();
        this.bumpDoc();
        return;
      case 'vc.ok':
      case 'vc.err': {
        const w = this.vcWaiting.get(m.rid);
        if (!w) return;
        this.vcWaiting.delete(m.rid);
        clearTimeout(w.timer);
        if (m.t === 'vc.ok') w.resolve(m.data);
        else w.reject(new VcError(m.code, m.reason));
        return;
      }
      case 'vc.event':
        for (const fn of [...this.vcEventSubs]) fn(m);
        return;
      case 'presence':
        this.peers = m.peers;
        if (!this.peers.some((p) => p.id !== this.clientId)) this.cursors.clear();
        this.bumpEph();
        return;
      case 'door':
        this.door = m.state;
        this.doorOwner = m.owner ?? '';
        this.doorLimited = m.limited ?? 0;
        // Anything sent while the door was shut was dropped by the server: send it again.
        if (m.state === 'open') for (const p of this.pending) { p.sentGen = -1; this.sendPending(p, this.gen); }
        this.bumpEph();
        return;
      case 'role':
        this.role = m.role;
        this.userId = m.user;
        this.bumpEph();
        return;
      case 'knocks':
        this.knocks = m.list ?? [];
        this.bumpEph();
        return;
      case 'cursor':
        if (m.x === null || m.y === null) this.cursors.delete(m.id);
        else this.cursors.set(m.id, { x: m.x, y: m.y });
        this.bumpEph();
        return;
    }
  }

  // ---- rich text (server cap 'ytext') ----

  get canYText(): boolean {
    return this.caps.includes('ytext');
  }

  /**
   * The Yjs doc of a note. Edits made to it are sent as card.yupdate ops, and
   * updates that arrive from the server are applied to it. The server only
   * orders and forwards them; Yjs does the merging.
   */
  yDoc(id: string): Y.Doc {
    let d = this.ydocs.get(id);
    if (!d) {
      d = this.freshYDoc(id);
      this.ydocs.set(id, d);
    }
    return d;
  }

  /** Calls fn when the Yjs doc of a note is replaced (a revert or merge reset its text); ask yDoc(id) again. */
  onYReset(id: string, fn: () => void): () => void {
    let set = this.yResetSubs.get(id);
    if (!set) this.yResetSubs.set(id, (set = new Set()));
    set.add(fn);
    return () => void set.delete(fn);
  }

  /** A fresh doc from the confirmed update list, plus our own updates the server has not confirmed yet. */
  private freshYDoc(id: string): Y.Doc {
    const d = new Y.Doc();
    for (const u of this.confirmed.cards[id]?.y?.text ?? []) applyY(d, u);
    for (const p of this.pending) {
      for (const op of p.ops) {
        if (op.type === 'card.yupdate' && op.id === id && typeof op.fields?.text === 'string') applyY(d, op.fields.text);
      }
    }
    d.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin !== REMOTE) this.submit([{ type: 'card.yupdate', id, fields: { text: toB64(u) } }]);
    });
    return d;
  }

  /**
   * A reset throws the old text away, but a Yjs doc cannot forget updates, so the
   * doc is replaced (not edited). Pending local updates are replayed into the new one.
   */
  private rebuildYDoc(id: string) {
    const old = this.ydocs.get(id);
    if (!old) return;
    old.destroy();
    this.ydocs.set(id, this.freshYDoc(id));
    for (const fn of [...(this.yResetSubs.get(id) ?? [])]) fn();
  }

  /**
   * After a snapshot: if the open doc holds nothing the server list lacks, applying
   * the list (idempotent) is enough; otherwise the text was reset while we were away.
   */
  private syncYDoc(id: string) {
    const d = this.ydocs.get(id);
    if (!d) return;
    const fresh = this.freshYDoc(id);
    const have = Y.decodeStateVector(Y.encodeStateVector(d));
    const want = Y.decodeStateVector(Y.encodeStateVector(fresh));
    let subset = true;
    for (const [cl, clock] of have) if ((want.get(cl) ?? 0) < clock) subset = false;
    if (subset) {
      fresh.destroy();
      for (const u of this.confirmed.cards[id]?.y?.text ?? []) applyY(d, u);
    } else {
      d.destroy();
      this.ydocs.set(id, fresh);
      for (const fn of [...(this.yResetSubs.get(id) ?? [])]) fn();
    }
  }

  /** True when the server holds no rich text for this note yet (the note may still carry an old plain `text`). */
  yEmpty(id: string): boolean {
    return !(this.confirmed.cards[id]?.y?.text?.length);
  }

  private applyConfirmed(c: Commit) {
    if (c.seq <= this.confirmed.seq) return;
    if (c.seq !== this.confirmed.seq + 1) {
      this.ws?.close(); // gap: reconnect and ask again from our seq
      return;
    }
    applyCommit(this.confirmed, c);
    for (const op of c.ops) {
      this.clock.observe(op.stamp);
      if (op.type === 'card.yupdate') {
        const d = this.ydocs.get(op.id);
        const u = op.fields?.text;
        if (d && typeof u === 'string') applyY(d, u);
      } else if (op.type === 'card.yreset') {
        this.rebuildYDoc(op.id);
      }
    }
    if (c.client === this.clientId) {
      this.pending = this.pending.filter((p) => p.cs !== c.cs); // the echo is our acknowledgement
    } else {
      for (const op of c.ops) applyOp(this.view, op);
    }
  }

  private observeState(st: State) {
    const seen = (s?: Stamp) => s && this.clock.observe(s);
    for (const c of Object.values(st.cards)) {
      seen(c.created);
      seen(c.deleted);
      for (const f of Object.values(c.fields ?? {})) seen(f.s);
    }
    for (const e of Object.values(st.edges)) {
      seen(e.created);
      seen(e.deleted);
      for (const f of Object.values(e.fields ?? {})) seen(f.s);
    }
  }

  private rebuildView() {
    this.view = cloneState(this.confirmed);
    for (const p of this.pending) for (const op of p.ops) applyOp(this.view, op);
  }

  // ---- writing ----

  /** Stamps the drafts, applies them to the view at once and sends them as one atomic transaction. */
  submit(drafts: OpDraft[]): void {
    this.flushCoalesced(); // keep our own writes in the order they were made
    const ops: Op[] = drafts.map((d) => ({ ...d, stamp: this.clock.tick() }));
    this.send(ops);
  }

  private send(ops: Op[]) {
    for (const op of ops) applyOp(this.view, op);
    const p: Pending = { cs: this.nextCS++, ops, sentGen: -1 };
    this.pending.push(p);
    this.sendPending(p, this.gen);
    this.bumpDoc();
  }

  createCard(kind: string, fields: Record<string, unknown>, extra: OpDraft[] = []): string {
    const id = randomId('c');
    this.submit([{ type: 'card.create', id, kind, fields }, ...extra]);
    return id;
  }

  /** Card + edge in one transaction: both appear or neither does. */
  createCardLinked(kind: string, fields: Record<string, unknown>, otherId: string): { card: string; edge: string } {
    const card = randomId('c');
    const edge = randomId('e');
    this.submit([
      { type: 'card.create', id: card, kind, fields },
      { type: 'edge.create', id: edge, from: otherId, to: card },
    ]);
    return { card, edge };
  }

  setFields(id: string, fields: Record<string, unknown>): void {
    this.submit([{ type: 'card.set', id, fields }]);
  }

  deleteCard(id: string): void {
    this.submit([{ type: 'card.delete', id }]);
  }

  createEdge(from: string, to: string): string {
    const id = randomId('e');
    this.submit([{ type: 'edge.create', id, from, to }]);
    return id;
  }

  deleteEdge(id: string): void {
    this.submit([{ type: 'edge.delete', id }]);
  }

  /**
   * High-rate update (dragging, typing). The view changes immediately; the
   * network gets at most one transaction per throttleMs carrying the latest
   * value of everything touched. Call flush() when the gesture ends so the
   * final value is sent without waiting.
   */
  update(id: string, fields: Record<string, unknown>): void {
    const st = this.clock.tick();
    applyOp(this.view, { type: 'card.set', id, fields, stamp: st });
    this.coalesced.set(id, { ...this.coalesced.get(id), ...fields });
    this.bumpDoc();
    if (this.flushTimer) return;
    const wait = Math.max(0, this.opt.throttleMs - (this.opt.now() - this.lastFlush));
    this.flushTimer = setTimeout(() => this.flushCoalesced(), wait);
  }

  flush(): void {
    this.flushCoalesced();
  }

  private flushCoalesced() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.coalesced.size === 0) return;
    const ops: Op[] = [...this.coalesced].map(([id, fields]) => ({ type: 'card.set', id, fields, stamp: this.clock.tick() }));
    this.coalesced.clear();
    this.lastFlush = this.opt.now();
    this.send(ops);
  }

  // ---- version control ----

  private vcEventSubs = new Set<(e: VcEvent) => void>();

  /** Calls fn for every version event the server pushes (commit, revert, merge, branch, resync). Returns the unsubscribe. */
  onVcEvent(fn: (e: VcEvent) => void): () => void {
    this.vcEventSubs.add(fn);
    return () => this.vcEventSubs.delete(fn);
  }

  get canVersion(): boolean {
    return this.caps.includes('vc');
  }

  /**
   * Sends one version command (commit, log, diff, revert, branch.*, merge) on the
   * branch this connection belongs to. Resolves with the server's `data`; rejects
   * with a VcError (code from the protocol, or 'offline' / 'timeout').
   */
  vc<T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 15000): Promise<T> {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new VcError('offline', 'not connected'));
    const rid = String(this.nextRid++);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.vcWaiting.delete(rid);
        reject(new VcError('timeout', 'the server did not answer'));
      }, timeoutMs);
      this.vcWaiting.set(rid, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.rawSend({ t: 'vc', rid, cmd, args });
    });
  }

  private failVc(code: string, reason: string) {
    for (const w of this.vcWaiting.values()) {
      clearTimeout(w.timer);
      w.reject(new VcError(code, reason));
    }
    this.vcWaiting.clear();
  }

  // ---- ephemeral ----

  /** Pointer position in board coordinates; null = pointer left. Never stored by the server. */
  sendCursor(pos: Cursor | null): void {
    if (this.status !== 'online' || !this.peers.some((p) => p.id !== this.clientId)) return;
    this.cursorPending = pos;
    if (this.cursorTimer) return;
    const wait = Math.max(0, this.opt.cursorMs - (this.opt.now() - this.lastCursor));
    this.cursorTimer = setTimeout(() => {
      this.cursorTimer = null;
      const p = this.cursorPending;
      this.cursorPending = undefined;
      if (p === undefined) return;
      this.lastCursor = this.opt.now();
      this.rawSend({ t: 'cursor', x: p ? p.x : null, y: p ? p.y : null });
    }, wait);
  }
}
