// Pano başına bir Durable Object. Durum SQLite'ta; WebSocket'ler hibernation API'siyle tutulur
// (kimse yazmıyorsa nesne uyur, uyanınca durum SQLite'tan okunur).
//
// Anlam Go sunucusundakiyle aynı: işlem (txn) ya hep kabul ya hiç; kabul edilen işlem sıra numaralı bir
// commit olur ve herkese (gönderen dahil, o onay sayılır) yayılır. Birleştirme shared/doc.ts'te.

import { DurableObject } from 'cloudflare:workers';

import { Doc, type Commit, type DocJSON, type Op, type Touch } from '../shared/doc';
import { PROTOCOL_VERSION, type BoardMeta, type ClientMsg, type Peer, type ServerMsg } from '../shared/protocol';
import { LIMITS } from '../shared/specs';
import { NODE_ID } from '../shared/stamp';
import { validateTxn } from '../shared/validate';
import type { Env } from './index';

type Session = { client: string; user: string; name: string; avatar?: string; hello: boolean };
type StoredMeta = { title: string; parentId: string | null; rootId: string; ownerId: string | null; ownerName: string | null };

/** `since` bu kadardan fazla gerideyse delta yerine tam görüntü. */
const MAX_DELTA = 2000;
const CLIENT_TTL_MS = 24 * 3600 * 1000;

export class BoardDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private doc = new Doc();
  private seq = 0;
  private meta: StoredMeta | null = null;
  private id = '';

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      this.load();
    });
  }

  private migrate() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, kind TEXT NOT NULL, created TEXT NOT NULL, deleted TEXT);
      CREATE TABLE IF NOT EXISTS edges (id TEXT PRIMARY KEY, src TEXT NOT NULL, dst TEXT NOT NULL, created TEXT NOT NULL, deleted TEXT);
      CREATE TABLE IF NOT EXISTS fields (obj TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, v TEXT NOT NULL, s TEXT NOT NULL, PRIMARY KEY (obj, id, name)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS commits (seq INTEGER PRIMARY KEY, client TEXT NOT NULL, user TEXT NOT NULL, cs INTEGER NOT NULL, at INTEGER NOT NULL, ops TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS clients (client TEXT PRIMARY KEY, cs INTEGER NOT NULL, at INTEGER NOT NULL);
    `);
  }

  private load() {
    const m = this.sql.exec<{ v: string }>(`SELECT v FROM meta WHERE k = 'board'`).toArray()[0];
    this.meta = m ? (JSON.parse(m.v) as StoredMeta) : null;
    const idRow = this.sql.exec<{ v: string }>(`SELECT v FROM meta WHERE k = 'id'`).toArray()[0];
    this.id = idRow?.v ?? '';
    const json: DocJSON = { cards: {}, edges: {} };
    for (const r of this.sql.exec<{ id: string; kind: string; created: string; deleted: string | null }>(`SELECT * FROM cards`))
      json.cards[r.id] = { id: r.id, kind: r.kind, created: r.created, deleted: r.deleted, fields: {} };
    for (const r of this.sql.exec<{ id: string; src: string; dst: string; created: string; deleted: string | null }>(`SELECT * FROM edges`))
      json.edges[r.id] = { id: r.id, from: r.src, to: r.dst, created: r.created, deleted: r.deleted, fields: {} };
    for (const r of this.sql.exec<{ obj: string; id: string; name: string; v: string; s: string }>(`SELECT * FROM fields`)) {
      const target = r.obj === 'c' ? json.cards[r.id] : json.edges[r.id];
      if (target) target.fields[r.name] = { v: JSON.parse(r.v), s: r.s };
    }
    this.doc = Doc.fromJSON(json);
    this.seq = this.sql.exec<{ m: number | null }>(`SELECT MAX(seq) AS m FROM commits`).one().m ?? 0;
  }

  // ---- RPC (Worker'dan çağrılır; kimlik denetimi orada yapılır) ----

  /** Panoyu kurar. Zaten kuruluysa dokunmaz ve var olanı döndürür. */
  async init(id: string, meta: StoredMeta): Promise<BoardMeta> {
    if (!this.meta) {
      this.meta = meta;
      this.id = id;
      this.sql.exec(`INSERT OR REPLACE INTO meta (k, v) VALUES ('board', ?), ('id', ?)`, JSON.stringify(meta), id);
    }
    return this.boardMeta();
  }

  async getMeta(): Promise<BoardMeta | null> {
    return this.meta ? this.boardMeta() : null;
  }

  /** Kart sayısı ve sahibi (pano kartının altındaki "3 kart" yazısı için). */
  async summary(): Promise<{ count: number; ownerId: string | null } | null> {
    return this.meta ? { count: this.doc.liveCards().length, ownerId: this.meta.ownerId } : null;
  }

  async getState(): Promise<{ board: BoardMeta; seq: number; state: DocJSON } | null> {
    return this.meta ? { board: this.boardMeta(), seq: this.seq, state: this.doc.toJSON() } : null;
  }

  async rename(title: string): Promise<BoardMeta | null> {
    if (!this.meta) return null;
    this.meta = { ...this.meta, title: title.slice(0, 200) };
    this.sql.exec(`INSERT OR REPLACE INTO meta (k, v) VALUES ('board', ?)`, JSON.stringify(this.meta));
    this.broadcast({ t: 'meta', board: this.boardMeta() });
    return this.boardMeta();
  }

  /** Panoyu siler: depo boşalır, bağlı herkese `deleted` gider. */
  async destroy(): Promise<void> {
    this.broadcast({ t: 'deleted' });
    for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'deleted');
    await this.ctx.storage.deleteAll();
    this.meta = null;
    this.doc = new Doc();
    this.seq = 0;
    this.migrate();
  }

  private boardMeta(): BoardMeta {
    const m = this.meta!;
    return { id: this.id, title: m.title, parentId: m.parentId, rootId: m.rootId, ownerId: m.ownerId, ownerName: m.ownerName };
  }

  // ---- WebSocket ----

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    if (!this.meta) return new Response('no such board', { status: 404 });
    const dec = (h: string) => decodeURIComponent(req.headers.get(h) ?? '');
    const session: Session = { client: '', user: dec('X-Pano-User'), name: dec('X-Pano-Name'), avatar: dec('X-Pano-Avatar') || undefined, hello: false };
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment(session);
    return new Response(null, { status: 101, webSocket: pair[0], headers: { 'Sec-WebSocket-Protocol': 'pano.v1' } });
  }

  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* bağlantı kopmuş; webSocketClose halleder */
    }
  }

  private broadcast(msg: ServerMsg, except?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      const s = ws.deserializeAttachment() as Session | null;
      if (!s?.hello) continue;
      try {
        ws.send(data);
      } catch {
        /* yoksay */
      }
    }
  }

  private peers(): Peer[] {
    const seen = new Map<string, Peer>();
    for (const ws of this.ctx.getWebSockets()) {
      const s = ws.deserializeAttachment() as Session | null;
      if (s?.hello && !seen.has(s.user)) seen.set(s.user, { key: s.user, name: s.name, ...(s.avatar ? { avatarUrl: s.avatar } : {}) });
    }
    return [...seen.values()];
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const session = ws.deserializeAttachment() as Session | null;
    if (!session || typeof raw !== 'string' || raw.length > LIMITS.frame) {
      ws.close(1009, 'bad frame');
      return;
    }
    let msg: ClientMsg;
    try {
      msg = JSON.parse(raw) as ClientMsg;
    } catch {
      this.send(ws, { t: 'error', reason: 'invalid json' });
      return;
    }
    if (msg.t === 'hello') return this.onHello(ws, session, msg);
    if (!session.hello) {
      this.send(ws, { t: 'error', reason: 'hello first' });
      return;
    }
    switch (msg.t) {
      case 'txn':
        return this.onTxn(ws, session, msg.cs, msg.ops);
      case 'cursor':
        if (msg.x === null || msg.y === null || (Number.isFinite(msg.x) && Number.isFinite(msg.y)))
          this.broadcast({ t: 'cursor', key: session.user, name: session.name, x: msg.x, y: msg.y }, ws);
        return;
      case 'rename':
        if (typeof msg.title === 'string') await this.rename(msg.title);
        return;
      default:
        return; // knock/admit/... M7 parça 2-3'te (kapı)
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    const s = ws.deserializeAttachment() as Session | null;
    if (s) ws.serializeAttachment({ ...s, hello: false }); // gidenin kendisi artık "burada" sayılmaz
    try {
      ws.close(code === 1005 ? 1000 : code);
    } catch {
      /* zaten kapalı */
    }
    this.broadcast({ t: 'presence', peers: this.peers() });
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws, 1011);
  }

  private onHello(ws: WebSocket, session: Session, msg: Extract<ClientMsg, { t: 'hello' }>) {
    if (msg.v !== PROTOCOL_VERSION || typeof msg.client !== 'string' || !NODE_ID.test(msg.client)) {
      this.send(ws, { t: 'error', reason: 'bad hello' });
      return;
    }
    session.client = msg.client;
    session.hello = true;
    ws.serializeAttachment(session);
    const since = typeof msg.since === 'number' ? msg.since : null;
    const base = { v: PROTOCOL_VERSION, seq: this.seq, you: session.user, role: 'member' as const, board: this.boardMeta() };
    if (since !== null && since <= this.seq && this.seq - since <= MAX_DELTA) {
      const commits = this.sql
        .exec<{ seq: number; client: string; user: string; cs: number; at: number; ops: string }>(`SELECT * FROM commits WHERE seq > ? ORDER BY seq`, since)
        .toArray()
        .map((r): Commit => ({ seq: r.seq, client: r.client, user: r.user, cs: r.cs, at: r.at, ops: JSON.parse(r.ops) as Op[] }));
      this.send(ws, { t: 'sync', ...base, mode: 'delta', commits });
    } else {
      this.send(ws, { t: 'sync', ...base, mode: 'snapshot', state: this.doc.toJSON() });
    }
    this.broadcast({ t: 'presence', peers: this.peers() });
  }

  private onTxn(ws: WebSocket, session: Session, cs: number, ops: Op[]) {
    if (!Number.isInteger(cs) || cs < 1) {
      this.send(ws, { t: 'error', reason: 'bad cs' });
      return;
    }
    const known = this.sql.exec<{ cs: number }>(`SELECT cs FROM clients WHERE client = ?`, session.client).toArray()[0];
    if (known && cs <= known.cs) {
      this.send(ws, { t: 'ack', cs, dup: true });
      return;
    }
    const now = Date.now();
    const err = validateTxn(this.doc, ops, { client: session.client, now });
    if (err) {
      this.send(ws, { t: 'reject', cs, reason: err });
      return;
    }
    const touches: Touch[] = [];
    for (const op of ops) touches.push(...this.doc.apply(op));
    const commit: Commit = { seq: this.seq + 1, client: session.client, user: session.user, cs, at: now, ops };
    this.ctx.storage.transactionSync(() => {
      this.persist(touches);
      this.sql.exec(`INSERT INTO commits (seq, client, user, cs, at, ops) VALUES (?, ?, ?, ?, ?, ?)`, commit.seq, commit.client, commit.user, cs, now, JSON.stringify(ops));
      this.sql.exec(`INSERT OR REPLACE INTO clients (client, cs, at) VALUES (?, ?, ?)`, session.client, cs, now);
      this.sql.exec(`DELETE FROM clients WHERE at < ?`, now - CLIENT_TTL_MS);
    });
    this.seq = commit.seq;
    this.broadcast({ t: 'commit', commit });
  }

  /** Op'ların dokunduğu satırları yazar (tüm durumu değil). */
  private persist(touches: Touch[]) {
    for (const t of touches) {
      if (t.obj === 'c') {
        const c = this.doc.cards.get(t.id);
        if (!c) continue;
        if (t.row) this.sql.exec(`INSERT OR REPLACE INTO cards (id, kind, created, deleted) VALUES (?, ?, ?, ?)`, c.id, c.kind, c.created, c.deleted);
        for (const f of t.fields) this.putField('c', c.id, f, c.fields[f]);
      } else {
        const e = this.doc.edges.get(t.id);
        if (!e) continue;
        if (t.row) this.sql.exec(`INSERT OR REPLACE INTO edges (id, src, dst, created, deleted) VALUES (?, ?, ?, ?, ?)`, e.id, e.from, e.to, e.created, e.deleted);
        for (const f of t.fields) this.putField('e', e.id, f, e.fields[f]);
      }
    }
  }

  private putField(obj: 'c' | 'e', id: string, name: string, f: { v: unknown; s: string } | undefined) {
    if (!f) return;
    this.sql.exec(`INSERT OR REPLACE INTO fields (obj, id, name, v, s) VALUES (?, ?, ?, ?, ?)`, obj, id, name, JSON.stringify(f.v ?? null), f.s);
  }
}
