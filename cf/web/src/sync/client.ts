// Bir panonun WebSocket istemcisi. Durum LWW olduğu için tek bir kopya yeter: kendi op'larımızı hemen
// uygular, uzaktakileri geldikçe uygularız; ikisi de aynı sonuca varır (shared/doc.ts). Sunucudan gelen
// kendi commit'imiz onaydır (bekleyen listeden çıkar). Bağlantı kopunca bekleyenler aynı `cs` ile yeniden gider.

import * as Y from 'yjs';

import { Doc, type Commit, type Op } from '../../../shared/doc';
import { PROTOCOL_VERSION, SUBPROTOCOL, type BoardMeta, type ClientMsg, type CursorKind, type InkStroke, type Peer, type ServerMsg, type VcEvent } from '../../../shared/protocol';
import { LIMITS } from '../../../shared/specs';
import { Clock } from '../../../shared/stamp';

export type ClientEvents = {
  /** Başkasının op'ları belgeye uygulandı. */
  onRemote: (ops: Op[]) => void;
  /** Belge baştan kuruldu (tam görüntü ya da reddedilen yazı sonrası); arayüz her şeyi yeniden okumalı. */
  onReset: () => void;
  onStatus: (connected: boolean) => void;
  /** Bekleyen (sunucunun henüz onaylamadığı) işlem sayısı değişti. */
  onPending: (count: number) => void;
  onPeers: (peers: Peer[]) => void;
  onCursor: (c: { key: string; name: string; x: number | null; y: number | null; k?: CursorKind }) => void;
  /** Başkasının çizilmekte olan çizgileri (geçici; boş liste = bitti). */
  onInk?: (i: { key: string; name: string; scope: string; strokes: InkStroke[] }) => void;
  onMeta: (meta: BoardMeta | null) => void;
  onReject: (reason: string) => void;
  /** Sunucunun bildirdiği rol (el sıkışmada ve rol değişince). */
  onRole?: (role: string) => void;
  /** Üyelikten çıkarıldın (kapanış kodu 4403); yeniden bağlanma yok. */
  onRevoked?: () => void;
  /** Bir kartın Yjs durumu sunucuda sıfırlandı (geri dön / birleştir); açık editör yeniden kurulmalı. */
  onYReset?: (id: string) => void;
  /** Yeni commit / geri dönüş / birleştirme / dal olayı. */
  onVc?: (event: VcEvent) => void;
};

export type ClientOptions = {
  boardId: string;
  doc: Doc;
  seq: number;
  token: () => string | null;
  /** Hangi dal canlı izlenecek (varsayılan main). */
  branch?: string;
  /** Testlerde sahte soket. */
  socketFactory?: (url: string, protocols: string[]) => WebSocket;
};

export const REMOTE = Symbol('remote');
export const SEED = Symbol('seed');
const Y_BATCH_MS = 250;

export const toB64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromB64 = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));

type YEntry = { ydoc: Y.Doc; queue: Uint8Array[]; timer: number | null; held: Uint8Array | null };

const randomId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `c${[...bytes].map((b) => b.toString(36).padStart(2, '0')).join('')}`.slice(0, 20);
};

export class BoardClient {
  readonly doc: Doc;
  seq: number;
  readonly id = randomId();
  readonly clock = new Clock(this.id);
  private cs = 0;
  private pending = new Map<number, Op[]>();
  private ws: WebSocket | null = null;
  private closed = false;
  private resyncFull = false;
  private retry = 0;
  private timer: number | null = null;
  private ys = new Map<string, YEntry>();
  /** Açılışta (ya da sıfırlamada) belgede olan kartlar: yalnız bunların düz metninden Yjs tohumu atılır. */
  private seedable = new Set<string>();

  constructor(
    private readonly opts: ClientOptions,
    private readonly ev: ClientEvents,
  ) {
    this.doc = opts.doc;
    this.seq = opts.seq;
    for (const id of this.doc.cards.keys()) this.seedable.add(id);
  }

  /** Kart eski (Yjs'siz) bir not mu: düz metni editöre tohum olabilir. Sonradan gelen kartlar Yjs ile doğar. */
  canSeed(id: string) {
    return this.seedable.has(id) && !(this.doc.cards.get(id)?.y?.text?.length);
  }

  get pendingCount() {
    return this.pending.size;
  }

  connect() {
    if (this.closed) return;
    const token = this.opts.token();
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${scheme}://${location.host}/api/boards/${encodeURIComponent(this.opts.boardId)}/ws${this.opts.branch && this.opts.branch !== 'main' ? `?branch=${encodeURIComponent(this.opts.branch)}` : ''}`;
    const ws = (this.opts.socketFactory ?? ((u, p) => new WebSocket(u, p)))(url, token ? [SUBPROTOCOL, `bearer.${token}`] : [SUBPROTOCOL]);
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.retry = 0;
      this.raw({ t: 'hello', v: PROTOCOL_VERSION, client: this.id, since: this.resyncFull ? null : this.seq });
      this.resyncFull = false;
    };
    ws.onmessage = (e) => {
      try {
        this.handle(JSON.parse(String(e.data)) as ServerMsg);
      } catch (error) {
        console.error('Board message failed:', error);
      }
    };
    ws.onclose = (e) => {
      if (this.ws === ws) this.ws = null;
      this.synced = false;
      this.ev.onStatus(false);
      if (e.code === 4403) {
        this.closed = true;
        this.ev.onRevoked?.();
        return;
      }
      if (this.closed) return;
      // Bağlantı hiç açılamadıysa erişim kapanmış olabilir (el sıkışma 403): kısa bir yoklama ile ayırt et.
      if (!opened) void this.probe();
      this.retry += 1;
      this.timer = window.setTimeout(() => this.connect(), Math.min(5000, 300 * 2 ** Math.min(this.retry, 5)));
    };
    ws.onerror = () => ws.close();
  }

  private async probe() {
    const token = this.opts.token();
    try {
      const res = await fetch(`/api/boards/${encodeURIComponent(this.opts.boardId)}/path`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (res.status === 403 || res.status === 404) {
        this.closed = true;
        if (this.timer !== null) window.clearTimeout(this.timer);
        this.ev.onRevoked?.();
      }
    } catch {
      /* çevrimdışı: normal yeniden bağlanma sürer */
    }
  }

  close() {
    this.flushY();
    this.closed = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }

  /** Op'ları hemen uygular ve gönderir (bağlı değilse bağlanınca gider). */
  write(ops: Op[]) {
    for (let i = 0; i < ops.length; i += LIMITS.opsPerTxn) {
      const chunk = ops.slice(i, i + LIMITS.opsPerTxn);
      for (const op of chunk) this.doc.apply(op);
      const cs = ++this.cs;
      this.pending.set(cs, chunk);
      this.send({ t: 'txn', cs, ops: chunk });
    }
    this.ev.onPending(this.pending.size);
  }

  /**
   * Kartın metni için Y.Doc. Sunucudaki güncelleme listesinden kurulur; yerel düzenlemeler 250 ms'de bir
   * birleştirilip `card.yupdate` olarak gider. SEED kaynaklı güncelleme (eski notun düz metninden tohum)
   * ilk gerçek düzenlemeye kadar tutulur, böylece yalnız bakmak commit üretmez.
   */
  getYDoc(id: string): Y.Doc {
    const have = this.ys.get(id);
    if (have) return have.ydoc;
    const ydoc = new Y.Doc();
    const entry: YEntry = { ydoc, queue: [], timer: null, held: null };
    for (const b of this.doc.cards.get(id)?.y?.text ?? []) Y.applyUpdate(ydoc, fromB64(b), REMOTE);
    ydoc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      if (origin === SEED) {
        entry.held = entry.held ? Y.mergeUpdates([entry.held, u]) : u;
        return;
      }
      entry.queue.push(u);
      if (entry.timer === null) entry.timer = window.setTimeout(() => this.flushY(id), Y_BATCH_MS);
    });
    this.ys.set(id, entry);
    return ydoc;
  }

  /** Bir kartın bekleyen Y güncellemelerini gönderir. */
  flushY(id?: string) {
    if (id === undefined) {
      for (const k of [...this.ys.keys()]) this.flushY(k);
      return;
    }
    const e = this.ys.get(id);
    if (!e) return;
    if (e.timer !== null) window.clearTimeout(e.timer);
    e.timer = null;
    if (!e.queue.length) return;
    // Kart henüz belgeye yazılmadıysa (350 ms'lik yazma gecikmesi) güncellemeleri tut, biraz sonra yine dene.
    if (!this.doc.cards.has(id)) {
      e.timer = window.setTimeout(() => this.flushY(id), Y_BATCH_MS);
      return;
    }
    const parts = e.held ? [e.held, ...e.queue] : e.queue;
    e.held = null;
    e.queue = [];
    if (!this.doc.isCardLive(id)) return;
    this.write([{ type: 'card.yupdate', id, fields: { text: toB64(Y.mergeUpdates(parts)) }, stamp: this.clock.tick() }]);
  }

  private dropY(id: string) {
    const e = this.ys.get(id);
    if (!e) return;
    if (e.timer !== null) window.clearTimeout(e.timer);
    e.ydoc.destroy();
    this.ys.delete(id);
  }

  sendCursor(x: number | null, y: number | null, k?: CursorKind) {
    this.send({ t: 'cursor', x, y, ...(k && k !== 'arrow' ? { k } : {}) });
  }

  sendInk(scope: string, strokes: InkStroke[]) {
    this.send({ t: 'ink', scope, strokes });
  }

  rename(title: string) {
    this.send({ t: 'rename', title });
  }

  private connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private send(msg: ClientMsg) {
    if (!this.connected()) return;
    // hello'dan önce txn gitmesin: sunucu sync gönderene kadar bekleyenler `synced` bayrağıyla tutulur.
    if (msg.t !== 'hello' && !this.synced) return;
    this.raw(msg);
  }

  private synced = false;

  private raw(msg: ClientMsg) {
    this.ws?.send(JSON.stringify(msg));
  }

  private observe(ops: Op[]) {
    for (const op of ops) this.clock.observe(op.stamp);
  }

  private applyCommit(c: Commit) {
    if (c.seq <= this.seq) return;
    for (const op of c.ops) this.doc.apply(op);
    this.observe(c.ops);
    this.seq = c.seq;
    if (c.client !== this.id) {
      for (const op of c.ops) {
        if (op.type === 'card.yupdate') {
          const e = this.ys.get(op.id);
          if (e) Y.applyUpdate(e.ydoc, fromB64(op.fields.text), REMOTE);
        } else if (op.type === 'card.yreset') {
          this.dropY(op.id);
          this.seedable.add(op.id);
          this.ev.onYReset?.(op.id);
        }
      }
    }
    if (c.client === this.id) {
      this.pending.delete(c.cs);
      this.ev.onPending(this.pending.size);
    } else {
      this.ev.onRemote(c.ops);
    }
  }

  private resendPending() {
    for (const [cs, ops] of this.pending) this.raw({ t: 'txn', cs, ops });
  }

  private handle(m: ServerMsg) {
    switch (m.t) {
      case 'sync': {
        this.ev.onRole?.(m.role);
        this.ev.onMeta(m.board);
        if (m.mode === 'snapshot') {
          this.flushY();
          const fresh = Doc.fromJSON(m.state);
          this.doc.cards = fresh.cards;
          this.doc.edges = fresh.edges;
          this.seq = m.seq;
          // Henüz onaylanmamış yazılarımız ekranda kalsın: üstüne yeniden uygula.
          for (const ops of this.pending.values()) for (const op of ops) this.doc.apply(op);
          for (const c of this.doc.cards.values()) this.clock.observe(c.created);
          this.seedable = new Set(this.doc.cards.keys());
          for (const id of [...this.ys.keys()]) {
            this.dropY(id);
            this.ev.onYReset?.(id);
          }
          this.ev.onReset();
        } else {
          for (const c of m.commits) this.applyCommit(c);
        }
        this.synced = true;
        this.ev.onStatus(true);
        this.resendPending();
        return;
      }
      case 'commit':
        if (m.commit.seq > this.seq + 1) {
          // Bir commit kaçtı: baştan eşitle.
          this.ws?.close();
          return;
        }
        this.applyCommit(m.commit);
        return;
      case 'reject':
        console.warn('Board write rejected:', m.reason);
        this.pending.delete(m.cs);
        this.ev.onPending(this.pending.size);
        this.ev.onReject(m.reason);
        // Reddedilen yazı yerelde uygulanmıştı: sunucunun hâline dön.
        this.resyncFull = true;
        this.synced = false;
        this.ws?.close();
        return;
      case 'ack':
        this.pending.delete(m.cs);
        this.ev.onPending(this.pending.size);
        return;
      case 'presence':
        this.ev.onPeers(m.peers);
        return;
      case 'cursor':
        this.ev.onCursor(m);
        return;
      case 'ink':
        this.ev.onInk?.(m);
        return;
      case 'meta':
        this.ev.onMeta(m.board);
        return;
      case 'deleted':
        this.ev.onMeta(null);
        this.closed = true;
        return;
      case 'vc':
        this.ev.onVc?.(m.event);
        return;
      case 'error':
        console.warn('Board error:', m.reason);
        return;
    }
  }
}
