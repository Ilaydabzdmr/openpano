// Pano başına bir Durable Object. Durum SQLite'ta; WebSocket'ler hibernation API'siyle tutulur
// (kimse yazmıyorsa nesne uyur, uyanınca durum SQLite'tan okunur).
//
// Anlam Go sunucusundakiyle aynı: işlem (txn) ya hep kabul ya hiç; kabul edilen işlem sıra numaralı bir
// commit olur ve herkese (gönderen dahil, o onay sayılır) yayılır. Birleştirme shared/doc.ts'te.
//
// Dallar (branch) AYNI nesnenin içinde yaşar: her tablo bir `br` sütunu taşır, her dalın kendi canlı Doc'u
// ve kendi sıra numarası vardır. Sürüm deposu (objects/refs) tüm dallar için ortaktır. Neden ayrı DO değil:
// docs/mimari.md "M7 parça 2" bölümü.

import { DurableObject } from 'cloudflare:workers';

import { contentOf, emptyContent, diffContent, merge3, nextServerStamp, reconcile, type Conflict, type Content, type DiffEntry, type Pick, type Strategy } from '../shared/content';
import { Doc, type Commit, type DocJSON, type Op, type Touch } from '../shared/doc';
import { validInk } from '../shared/ink';
import { CURSOR_KINDS, PROTOCOL_VERSION, type BoardMeta, type CursorKind, type ClientMsg, type Peer, type ServerMsg, type VcEvent } from '../shared/protocol';
import { canEdit, isRole, isSuggestBranch, type ProjectRole } from '../shared/roles';
import { LIMITS } from '../shared/specs';
import { Bucket } from '../shared/bucket';
import { NODE_ID, makeStamp, parseStamp } from '../shared/stamp';
import { summarize, type CardHistorySummary } from '../shared/cardHistory';
import { validateTxn } from '../shared/validate';
import { countVisit, dueAt, sentence } from '../shared/visit';
import { deliver } from './notifications';
import type { Env } from './index';
import { changes, FileStore, mergeFiles, type Change, type FileErr, type Putted } from './files';
import { Repo } from './repo';
import { BOARD_PATH, defaultDiffers, type DiffResult, type Side } from '../shared/differ';
import { latestByReviewer, mergeVerdict, canCommentProposal, canOpenProposal, canReviewProposal, type Verdict } from '../shared/proposalRules';
import { ProposalStore, type Comment, type PErr, type Proposal, type PState, type Review } from './proposals';

type Session = { client: string; user: string; name: string; avatar?: string; hello: boolean; br: string; role?: ProjectRole; gone?: boolean; suggest?: boolean };
type StoredMeta = { title: string; parentId: string | null; rootId: string; ownerId: string | null; ownerName: string | null };
type Entry = { doc: Doc; seq: number };
export type VcErr = { error: string; status: number };
const err = (error: string, status = 400): VcErr => ({ error, status });

/** `since` bu kadardan fazla gerideyse delta yerine tam görüntü. */
const MAX_DELTA = 2000;
const CLIENT_TTL_MS = 24 * 3600 * 1000;
export const MAIN = 'main';
export const MAX_SUGGEST_BRANCHES = 10;
const MAX_BRANCHES = 20;
export const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;
const HASH = /^[0-9a-f]{64}$/;
/** Dal kurulurken satırların `created` damgası: her gerçek damgadan küçük. */
const ZERO_STAMP = makeStamp(0, 0, 'srv');
/** Bir commit satırının op'ları bundan büyükse satıra yazılmaz (2 MB sınırı); gelen delta yerine tam görüntü gider. */
const BIG_OPS = 1_500_000;

export type LogEntry = { hash: string; parents: string[]; author: string; message: string; time: number; tree: string };
export type FileEntry = { name: string; path: string; kind: 'blob' | 'tree'; hash?: string; size?: number; count?: number };
export type BranchInfo = { name: string; head: string | null; author: string; created: number; base: string | null };
export type MergeResult = { applied: true; hash: string; fileConflicts?: string[] } | { applied: false; upToDate: true } | { applied: false; conflicts: Conflict[]; fileConflicts?: string[] };
type MergePlan = { plan: true; e: Entry; content: Content; files: Record<string, string>; headT: string; baseHash: string | null; fileConflicts: string[] };

export class BoardDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private repo: Repo;
  private files: FileStore;
  private props: ProposalStore;
  private branches = new Map<string, Entry>();
  private meta: StoredMeta | null = null;
  private id = '';

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.repo = new Repo(this.sql);
    this.files = new FileStore(this.sql, this.repo);
    this.props = new ProposalStore(this.sql as never);
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      this.loadMeta();
    });
  }

  private migrate() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    // v1 (dal öncesi, M7 parça 1) tabloları `br` sütunsuzdu: adını değiştir, v2'yi kur, satırları 'main'e taşı.
    const legacy = this.sql.exec(`SELECT 1 FROM pragma_table_info('cards')`).toArray().length > 0 && this.sql.exec(`SELECT 1 FROM pragma_table_info('cards') WHERE name = 'br'`).toArray().length === 0;
    if (legacy) for (const t of ['cards', 'edges', 'fields', 'commits']) this.sql.exec(`ALTER TABLE ${t} RENAME TO ${t}_v1`);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS branches (name TEXT PRIMARY KEY, base TEXT, created INTEGER NOT NULL, author TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS cards (br TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, created TEXT NOT NULL, deleted TEXT, PRIMARY KEY (br, id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS edges (br TEXT NOT NULL, id TEXT NOT NULL, src TEXT NOT NULL, dst TEXT NOT NULL, created TEXT NOT NULL, deleted TEXT, PRIMARY KEY (br, id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS fields (br TEXT NOT NULL, obj TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, v TEXT NOT NULL, s TEXT NOT NULL, PRIMARY KEY (br, obj, id, name)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS yupd (br TEXT NOT NULL, id TEXT NOT NULL, field TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (br, id, field, idx)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS commits (br TEXT NOT NULL, seq INTEGER NOT NULL, client TEXT NOT NULL, user TEXT NOT NULL, cs INTEGER NOT NULL, at INTEGER NOT NULL, ops TEXT NOT NULL, big INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (br, seq)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS clients (client TEXT PRIMARY KEY, cs INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS visits (user TEXT PRIMARY KEY, name TEXT NOT NULL, started INTEGER NOT NULL, last_write INTEGER NOT NULL, left_at INTEGER, files TEXT NOT NULL DEFAULT '[]') WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS people (user TEXT PRIMARY KEY, name TEXT NOT NULL, avatar TEXT, at INTEGER NOT NULL) WITHOUT ROWID;
    `);
    this.repo.init();
    this.files.init();
    this.props.init();
    if (legacy) {
      this.sql.exec(`INSERT INTO cards SELECT 'main', id, kind, created, deleted FROM cards_v1`);
      this.sql.exec(`INSERT INTO edges SELECT 'main', id, src, dst, created, deleted FROM edges_v1`);
      this.sql.exec(`INSERT INTO fields SELECT 'main', obj, id, name, v, s FROM fields_v1`);
      this.sql.exec(`INSERT INTO commits (br, seq, client, user, cs, at, ops) SELECT 'main', seq, client, user, cs, at, ops FROM commits_v1`);
      for (const t of ['cards', 'edges', 'fields', 'commits']) this.sql.exec(`DROP TABLE ${t}_v1`);
    }
    this.sql.exec(`INSERT OR IGNORE INTO branches (name, base, created, author) VALUES (?, NULL, ?, '')`, MAIN, Date.now());
  }

  private loadMeta() {
    const m = this.sql.exec<{ v: string }>(`SELECT v FROM meta WHERE k = 'board'`).toArray()[0];
    this.meta = m ? (JSON.parse(m.v) as StoredMeta) : null;
    this.id = this.sql.exec<{ v: string }>(`SELECT v FROM meta WHERE k = 'id'`).toArray()[0]?.v ?? '';
  }

  // ---- dal başına canlı durum ----

  private branchExists(br: string) {
    return this.sql.exec(`SELECT 1 FROM branches WHERE name = ?`, br).toArray().length > 0;
  }

  /** Dalın canlı durumu (ilk istekte SQLite'tan okunur). Dal yoksa null. */
  private entry(br: string): Entry | null {
    const hit = this.branches.get(br);
    if (hit) return hit;
    if (!this.branchExists(br)) return null;
    const json: DocJSON = { cards: {}, edges: {} };
    for (const r of this.sql.exec<{ id: string; kind: string; created: string; deleted: string | null }>(`SELECT id, kind, created, deleted FROM cards WHERE br = ?`, br))
      json.cards[r.id] = { id: r.id, kind: r.kind, created: r.created, deleted: r.deleted, fields: {} };
    for (const r of this.sql.exec<{ id: string; src: string; dst: string; created: string; deleted: string | null }>(`SELECT id, src, dst, created, deleted FROM edges WHERE br = ?`, br))
      json.edges[r.id] = { id: r.id, from: r.src, to: r.dst, created: r.created, deleted: r.deleted, fields: {} };
    for (const r of this.sql.exec<{ obj: string; id: string; name: string; v: string; s: string }>(`SELECT obj, id, name, v, s FROM fields WHERE br = ?`, br)) {
      const target = r.obj === 'c' ? json.cards[r.id] : json.edges[r.id];
      if (target) target.fields[r.name] = { v: JSON.parse(r.v), s: r.s };
    }
    for (const r of this.sql.exec<{ id: string; field: string; data: string }>(`SELECT id, field, data FROM yupd WHERE br = ? ORDER BY id, field, idx`, br)) {
      const c = json.cards[r.id];
      if (c) ((c.y ??= {})[r.field] ??= []).push(r.data);
    }
    const seq = this.sql.exec<{ m: number | null }>(`SELECT MAX(seq) AS m FROM commits WHERE br = ?`, br).one().m ?? 0;
    const e = { doc: Doc.fromJSON(json), seq };
    this.branches.set(br, e);
    return e;
  }

  /** Kimsenin bağlı olmadığı dalların belleğini bırak (main hariç). */
  private dropIdle() {
    const live = new Set(this.sessions().map((s) => s.br));
    for (const br of [...this.branches.keys()]) if (br !== MAIN && !live.has(br)) this.branches.delete(br);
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
    return this.meta ? { count: this.entry(MAIN)!.doc.liveCards().length, ownerId: this.meta.ownerId } : null;
  }

  async getState(br = MAIN): Promise<{ board: BoardMeta; seq: number; state: DocJSON } | null> {
    const e = this.meta ? this.entry(br) : null;
    return this.meta && e ? { board: this.boardMeta(), seq: e.seq, state: e.doc.toJSON() } : null;
  }

  /**
   * Kartın geçmişi (kim ekledi, kim en son değiştirdi). Commit'ler silinmediği için tamdır; yalnız büyük sunucu
   * commit'lerinin (`big`) op'ları saklanmaz. Oluşturma commit'i yoksa kartın damgasındaki istemciden yazan bulunur.
   */
  async cardHistory(br: string, cardId: string): Promise<(CardHistorySummary & { kind: string; deleted: boolean; names: Record<string, { name: string; avatar?: string }> }) | null> {
    const e = this.meta ? this.entry(br) : null;
    const card = e?.doc.cards.get(cardId);
    if (!e || !card) return null;
    const rows = this.sql
      .exec<{ client: string; user: string; at: number; ops: string }>(`SELECT client, user, at, ops FROM commits WHERE br = ? AND big = 0 AND instr(ops, ?) > 0 ORDER BY seq`, br, `"id":${JSON.stringify(cardId)}`)
      .toArray();
    const sum = summarize(rows, cardId);
    if (!sum.created) {
      const st = parseStamp(card.created);
      const by = st ? this.sql.exec<{ user: string }>(`SELECT user FROM commits WHERE client = ? LIMIT 1`, st.node).toArray()[0] : undefined;
      if (st && by) sum.created = { user: by.user, srv: false, kind: 'created', at: st.wall, first: st.wall, count: 1 };
    }
    const ids = new Set([sum.created, sum.edited, sum.moved, ...sum.events].flatMap((x) => (x && !x.srv ? [x.user] : [])));
    const names: Record<string, { name: string; avatar?: string }> = {};
    for (const id of ids) {
      const p = this.sql.exec<{ name: string; avatar: string | null }>(`SELECT name, avatar FROM people WHERE user = ?`, id).toArray()[0];
      if (p) names[id] = { name: p.name, ...(p.avatar ? { avatar: p.avatar } : {}) };
    }
    return { ...sum, kind: card.kind, deleted: !e.doc.isCardLive(cardId), names };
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
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.meta = null;
    this.branches.clear();
    this.migrate();
  }

  /** Kullanıcının bu panodaki açık bağlantılarını kapatır (rol değişti ya da üyelikten çıkarıldı). */
  async kick(userId: string, code: number, reason: string): Promise<number> {
    let n = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const s = ws.deserializeAttachment() as Session | null;
      if (s?.user !== userId) continue;
      n++;
      try {
        ws.close(code, reason);
      } catch {
        /* zaten kapalı */
      }
    }
    return n;
  }

  private boardMeta(): BoardMeta {
    const m = this.meta!;
    return { id: this.id, title: m.title, parentId: m.parentId, rootId: m.rootId, ownerId: m.ownerId, ownerName: m.ownerName };
  }

  // ---- sürüm kontrolü (RPC) ----

  private headOf(br: string) {
    return this.repo.ref(`heads/${br}`);
  }

  async vcBranches(): Promise<BranchInfo[]> {
    return this.sql
      .exec<{ name: string; base: string | null; created: number; author: string }>(`SELECT name, base, created, author FROM branches ORDER BY created, name`)
      .toArray()
      .map((b) => ({ ...b, head: this.headOf(b.name) }));
  }

  async vcLog(br: string, limit = 50): Promise<LogEntry[] | VcErr> {
    if (!this.branchExists(br)) return err('no such branch', 404);
    const head = this.headOf(br);
    if (!head) return [];
    return this.repo.log(head, Math.min(Math.max(limit, 1), 200)).map(({ hash, c }) => ({ hash, parents: c.parents, author: c.author, message: c.message, time: c.time, tree: c.tree }));
  }

  /** `ref`: commit hash'i ya da `live:<dal>` (dalın şimdiki canlı hâli). */
  private contentAt(ref: string): Content | VcErr {
    if (ref === '') return emptyContent(); // ilk kaydın öncesi
    if (ref.startsWith('live:')) {
      const e = this.entry(ref.slice(5));
      return e ? contentOf(e.doc) : err('no such branch', 404);
    }
    const c = HASH.test(ref) ? this.repo.commit(ref) : null;
    return c ? this.repo.content(c.tree) : err('no such commit', 404);
  }

  async vcDiff(from: string, to: string): Promise<{ entries: DiffEntry[]; truncated: boolean } | VcErr> {
    const a = this.contentAt(from);
    if ('error' in a) return a;
    const b = this.contentAt(to);
    if ('error' in b) return b;
    return diffContent(a, b);
  }

  /** Canlı hâli commit'ler. Son commit'le aynıysa hiçbir şey yazmaz. `expect`: beklenen dal ucu (CAS). */
  async vcCommit(br: string, message: string, author: string, expect?: string | null): Promise<{ hash: string; unchanged: boolean } | VcErr> {
    const e = this.entry(br);
    if (!e) return err('no such branch', 404);
    const head = this.headOf(br);
    if (expect !== undefined && expect !== head) return err('ref_moved', 409);
    const res = this.ctx.storage.transactionSync(() => this.snapshot(br, e, message || 'Saved', author, Date.now()));
    if (!res.unchanged) this.announce('commit', br, res.hash, author, message);
    return res;
  }

  /** Canlı durumu commit nesnesine çevirir (ek ata varsa `extraParents`). Çağıran transaction içindedir. */
  private snapshot(br: string, e: Entry, message: string, author: string, now: number, extraParents: string[] = [], force = false): { hash: string; unchanged: boolean } {
    const head = this.headOf(br);
    const headC = head ? this.repo.commit(head) : null;
    const tree = this.repo.putContent(contentOf(e.doc), headC ? this.repo.tree(headC.tree) : null, this.files.list(br));
    if (headC && headC.tree === tree && !force) return { hash: head!, unchanged: true };
    const hash = this.repo.putCommit({ tree, parents: [...(head ? [head] : []), ...extraParents], author, message: message.slice(0, 500), time: now, branch: br });
    if (!this.repo.cas(`heads/${br}`, head, hash)) throw new Error('ref_moved');
    return { hash, unchanged: false };
  }

  /** Sunucunun kendi op'larını bir dala yazar ve yayar (revert/merge). Çağıran transaction içindedir. */
  private writeServerOps(br: string, e: Entry, ops: Op[], author: string, now: number): Commit {
    const touches: Touch[] = [];
    for (const op of ops) touches.push(...e.doc.apply(op));
    this.persist(br, e.doc, touches);
    const json = JSON.stringify(ops);
    const big = json.length > BIG_OPS ? 1 : 0;
    const commit: Commit = { seq: e.seq + 1, client: 'srv', user: author, cs: 0, at: now, ops };
    this.sql.exec(`INSERT INTO commits (br, seq, client, user, cs, at, ops, big) VALUES (?, ?, 'srv', ?, 0, ?, ?, ?)`, br, commit.seq, author, now, big ? '[]' : json, big);
    e.seq = commit.seq;
    return commit;
  }

  private ship(br: string, commit: Commit) {
    if (commit.ops.length) this.broadcast({ t: 'commit', commit }, undefined, br);
  }

  async vcRevert(br: string, to: string, author: string): Promise<{ hash: string; ops: number } | VcErr> {
    const e = this.entry(br);
    if (!e) return err('no such branch', 404);
    const target = HASH.test(to) ? this.repo.commit(to) : null;
    if (!target) return err('no such commit', 404);
    const now = Date.now();
    const out = this.ctx.storage.transactionSync(() => {
      // Kaydedilmemiş değişiklik kaybolmasın: önce otomatik kayıt, geri dönüş de geri alınabilir olsun.
      this.snapshot(br, e, 'Autosave before restoring', author, now);
      const ops = reconcile(e.doc, this.repo.content(target.tree), nextServerStamp(e.doc, now));
      const commit = this.writeServerOps(br, e, ops, author, now);
      this.files.replace(br, this.repo.treeFiles(target.tree)); // dosyalar da aynı transaction'da geri döner
      const { hash } = this.snapshot(br, e, `Restored: ${target.message}`, author, now + 1, [], true);
      return { hash, ops: ops.length, commit };
    });
    this.ship(br, out.commit);
    this.announce('revert', br, out.hash, author, `Restored: ${target.message}`);
    this.dropIdle();
    return { hash: out.hash, ops: out.ops };
  }

  /** Yeni dal. `from`: dal adı (canlı hâli) ya da commit hash'i. */
  async vcBranch(name: string, from: string, author: string): Promise<{ name: string; hash: string } | VcErr> {
    if (!BRANCH_NAME.test(name)) return err('bad branch name');
    if (this.branchExists(name)) return err('branch exists', 409);
    if ((this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM branches`).one().n ?? 0) >= MAX_BRANCHES) return err(`at most ${MAX_BRANCHES} branches`, 409);
    let content: Content;
    let parent: string | null;
    let files: Record<string, string>;
    if (HASH.test(from)) {
      const c = this.repo.commit(from);
      if (!c) return err('no such commit', 404);
      content = this.repo.content(c.tree);
      files = this.repo.treeFiles(c.tree);
      parent = from;
    } else {
      const src = this.entry(from);
      if (!src) return err('no such branch', 404);
      content = contentOf(src.doc);
      files = this.files.list(from);
      parent = this.headOf(from);
    }
    const now = Date.now();
    const hash = this.ctx.storage.transactionSync(() => {
      this.sql.exec(`INSERT INTO branches (name, base, created, author) VALUES (?, ?, ?, ?)`, name, parent, now, author);
      this.seed(name, content);
      this.files.replace(name, files);
      const tree = this.repo.putContent(content, parent ? this.repo.tree(this.repo.commit(parent)!.tree) : null, files);
      const h = this.repo.putCommit({ tree, parents: parent ? [parent] : [], author, message: `Branch: ${name}`, time: now, branch: name });
      this.repo.cas(`heads/${name}`, null, h);
      return h;
    });
    this.announce('branch', name, hash, author, `Branch: ${name}`);
    return { name, hash };
  }

  /** Bir içeriği dalın satırları olarak yazar. */
  private seed(br: string, c: Content) {
    const putFields = (obj: 'c' | 'e', id: string, f: Record<string, { v: unknown; s: string }>) => {
      for (const [n, x] of Object.entries(f)) this.sql.exec(`INSERT INTO fields (br, obj, id, name, v, s) VALUES (?, ?, ?, ?, ?, ?)`, br, obj, id, n, JSON.stringify(x.v ?? null), x.s);
    };
    for (const [id, k] of Object.entries(c.cards)) {
      this.sql.exec(`INSERT INTO cards (br, id, kind, created, deleted) VALUES (?, ?, ?, ?, NULL)`, br, id, k.kind, ZERO_STAMP);
      putFields('c', id, k.fields);
      for (const [f, list] of Object.entries(k.y ?? {})) list.forEach((d, i) => this.sql.exec(`INSERT INTO yupd (br, id, field, idx, data) VALUES (?, ?, ?, ?, ?)`, br, id, f, i, d));
    }
    for (const [id, k] of Object.entries(c.edges)) {
      this.sql.exec(`INSERT INTO edges (br, id, src, dst, created, deleted) VALUES (?, ?, ?, ?, ?, NULL)`, br, id, k.from, k.to, ZERO_STAMP);
      putFields('e', id, k.fields);
    }
  }

  async vcDeleteBranch(name: string, author: string): Promise<{ ok: true } | VcErr> {
    if (name === MAIN) return err('main cannot be deleted', 409);
    if (!this.branchExists(name)) return err('no such branch', 404);
    if (this.props.openFor(name)) return err('open proposal uses this branch', 409);
    for (const ws of this.ctx.getWebSockets()) {
      if ((ws.deserializeAttachment() as Session | null)?.br === name) ws.close(4404, 'branch deleted');
    }
    this.ctx.storage.transactionSync(() => {
      for (const t of ['cards', 'edges', 'fields', 'yupd', 'commits']) this.sql.exec(`DELETE FROM ${t} WHERE br = ?`, name);
      this.files.dropBranch(name);
      this.sql.exec(`DELETE FROM branches WHERE name = ?`, name);
      this.repo.dropRef(`heads/${name}`);
    });
    this.branches.delete(name);
    this.announce('delete', name, null, author, `Branch deleted: ${name}`);
    return { ok: true };
  }

  /**
   * Birleştirmeyi hesaplar, hiçbir şey yazmaz. `strictFiles`: iki tarafın da değiştirdiği dosyada açık seçim
   * (`filePicks`) ya da strateji yoksa çakışma sayılır (öneri birleştirmede sessiz seçim yok).
   */
  private planMerge(into: string, from: string, strategy?: Strategy, picks?: Pick[], filePicks?: Record<string, 'ours' | 'theirs'>, strictFiles = false): MergePlan | MergeResult | VcErr {
    const e = this.entry(into);
    if (!e || !this.branchExists(from)) return err('no such branch', 404);
    if (into === from) return err('cannot merge a branch into itself');
    if (strategy !== undefined && !['ours', 'theirs', 'lww'].includes(strategy)) return err('bad strategy');
    const headO = this.headOf(into);
    const headT = this.headOf(from);
    if (!headO || !headT) return err('both branches need a commit', 409);
    const baseHash = this.repo.forkBase(headO, headT);
    if (baseHash === headT) return { applied: false, upToDate: true };
    const baseTree = baseHash ? this.repo.commit(baseHash)!.tree : null;
    const base = baseTree ? this.repo.content(baseTree) : { cards: {}, edges: {}, dead: { cards: {}, edges: {} } };
    const theirsTree = this.repo.commit(headT)!.tree;
    const theirs = this.repo.content(theirsTree);
    const { content, conflicts } = merge3(base, contentOf(e.doc), theirs, strategy, Array.isArray(picks) ? picks : []);
    // Dosyalar yola göre üç yönlü birleşir; iki tarafın da değiştirdiği dosyada `theirs` stratejisi değilse bizimki kalır.
    const mf = mergeFiles(baseTree ? this.repo.treeFiles(baseTree) : {}, this.files.list(into), this.repo.treeFiles(theirsTree), strategy === 'theirs', filePicks);
    const fileUnresolved = strictFiles && !strategy ? mf.unresolved : [];
    if (conflicts.length || fileUnresolved.length) return { applied: false, conflicts, ...(strictFiles ? { fileConflicts: fileUnresolved } : {}) };
    return { plan: true, e, content, files: mf.files, headT, baseHash, fileConflicts: mf.conflicts };
  }

  /** Planı `into` dalına uygular: pano op'ları, dosyalar ve commit tek transaction'da. `inTxn`: aynı transaction'a eklenecek iş. */
  private applyMerge(into: string, plan: MergePlan, msg: string, author: string, inTxn?: (hash: string) => void): { applied: true; hash: string; fileConflicts?: string[] } {
    const { e, content, files, headT } = plan;
    const now = Date.now();
    const out = this.ctx.storage.transactionSync(() => {
      const ops = reconcile(e.doc, content, nextServerStamp(e.doc, now));
      const commit = this.writeServerOps(into, e, ops, author, now);
      this.files.replace(into, files);
      const { hash } = this.snapshot(into, e, msg, author, now, [headT], true);
      inTxn?.(hash);
      return { hash, commit };
    });
    this.ship(into, out.commit);
    this.announce('merge', into, out.hash, author, msg);
    this.dropIdle();
    return { applied: true, hash: out.hash, ...(plan.fileConflicts.length ? { fileConflicts: plan.fileConflicts } : {}) };
  }

  /** `from` dalının commit'lenmiş ucunu `into` dalının canlı hâline birleştirir. Çözülmemiş çakışma varsa hiçbir şey uygulanmaz. */
  async vcMerge(into: string, from: string, author: string, strategy?: Strategy, picks?: Pick[], message?: string): Promise<MergeResult | VcErr> {
    const plan = this.planMerge(into, from, strategy, picks);
    if (!('plan' in plan)) return plan;
    return this.applyMerge(into, plan, (message || `Merge: ${from} → ${into}`).slice(0, 500), author);
  }

  private announce(kind: VcEvent['kind'], branch: string, head: string | null, author: string, message: string) {
    this.broadcast({ t: 'vc', event: { kind, branch, head, author, message, time: Date.now() } });
  }

  // ---- öneriler (yalnız kök pano; ana dal MAIN'e birleşir) ----

  /** Tek yetki noktası: öneri uçları her çağrıda rolü ve proje ayarlarını bu kimlikle yollar (sunucu içi, istemciden gelmez). */
  private propGate(): PErr | null {
    return this.isRoot() ? null : { status: 404, code: 'not_root', error: 'proposals live on the project root board' };
  }

  private pe(status: number, code: string, error: string): PErr {
    return { status, code, error };
  }

  async propList(state?: string): Promise<{ proposals: (Proposal & { head: string | null; comments: number })[] } | PErr> {
    const g = this.propGate();
    if (g) return g;
    const s = state === 'open' || state === 'merged' || state === 'closed' ? (state as PState) : undefined;
    return { proposals: this.props.list(s).map((p) => ({ ...p, head: p.state === 'merged' ? p.headHash : this.headOf(p.branch), comments: this.props.commentCount(p.id) })) };
  }

  // ---- açık projede üye olmayanın önerileri (yalnız kök pano; kendi dalı, ana dal korunur) ----

  /** Kişinin öneri dalını hazırlar: yoksa ana daldan açar; önerisi birleştiyse yeniden ana daldan başlatır. */
  async vcSuggest(name: string, author: string): Promise<{ branch: string; created: boolean; proposal: Proposal | null } | VcErr> {
    const g = this.propGate();
    if (g) return err('suggestions work on the project root board', 409);
    if (!isSuggestBranch(name)) return err('bad branch name');
    let created = false;
    this.ensureMainBase(author);
    // Dal ana dalın KAYITLI ucundan çıkar; kayıtsız (canlı) içeriği taban sayılsın diye önce ana dalı kaydet.
    const mainE = this.entry(MAIN);
    if (mainE && this.headOf(MAIN)) {
      const saved = this.ctx.storage.transactionSync(() => this.snapshot(MAIN, mainE, 'Saved for suggestion', author, Date.now()));
      if (!saved.unchanged) this.announce('commit', MAIN, saved.hash, author, 'Saved for suggestion');
    }
    if (this.branchExists(name) && !this.props.openFor(name)) {
      // Açık önerisi olmayan dal, ya birleşmiş/reddedilmiş ucu kalmışsa ya da hiç dokunulmamışsa bayattır: ana daldan yeniden aç.
      const head = this.headOf(name);
      const hc = head ? this.repo.commit(head) : null;
      const e = this.entry(name);
      // Canlı hâl son commit'le aynı mı (kaydedilmemiş yeni iş yok)?
      const clean = !!hc && !!e && hc.tree === this.repo.putContent(contentOf(e.doc), this.repo.tree(hc.tree), this.files.list(name));
      const props = this.props.list().filter((p) => p.branch === name);
      const done = clean && props.some((p) => p.state === 'closed' || (p.state === 'merged' && p.headHash === head));
      const pristine = clean && hc!.message === `Branch: ${name}`;
      if (done || pristine) {
        const del = await this.vcDeleteBranch(name, author);
        if ('error' in del) return del;
      }
    }
    if (!this.branchExists(name)) {
      const n = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM branches WHERE name LIKE 's-%'`).one().n ?? 0;
      if (n >= MAX_SUGGEST_BRANCHES) return err('too many open suggestions on this board', 409);
      const r = await this.vcBranch(name, MAIN, author);
      if ('error' in r) return r;
      created = true;
    }
    return { branch: name, created, proposal: this.props.openFor(name) };
  }

  /**
   * Ana dalda hiç kayıtlı sürüm yoksa öneri ile karşılaştıracak taban da yoktur. Burada tabanı kurar:
   * `branch` verilmişse (eski, ana dal boşken açılmış dal) dalın kök commit'i ana dalın ucu olur; çünkü o commit
   * dalın açıldığı andaki ana dal içeriğidir. Yoksa ana dalın canlı hâli "Initial version" olarak commit'lenir.
   */
  private ensureMainBase(author: string, branch?: string) {
    if (this.headOf(MAIN)) return;
    const bh = branch ? this.headOf(branch) : null;
    const root = bh ? this.repo.rootOf(bh) : null;
    if (root && this.repo.cas(`heads/${MAIN}`, null, root)) return;
    const e = this.entry(MAIN);
    if (e) this.ctx.storage.transactionSync(() => this.snapshot(MAIN, e, 'Initial version', author, Date.now()));
  }

  /** Öneriyi gönderir: dalı commit'ler, açık öneri yoksa açar (varsa yeni uçla günceller) ve sahibe bildirir. */
  async propSuggest(input: { title: unknown; body: unknown; branch: string }, who: { id: string; name: string }): Promise<{ proposal: Proposal; updated: boolean } | PErr> {
    const g = this.propGate();
    if (g) return g;
    const branch = input.branch;
    if (!isSuggestBranch(branch) || !this.branchExists(branch)) return this.pe(404, 'no_branch', 'open Suggest changes first');
    const c = await this.vcCommit(branch, 'Suggested changes', who.name);
    if ('error' in c) return this.pe(c.status, 'commit_failed', c.error);
    this.ensureMainBase(who.name, branch);
    const head = this.headOf(branch);
    const main = this.headOf(MAIN);
    if (!head || !main) return this.pe(409, 'no_commit', 'both branches need at least one version');
    if (this.repo.mergeBase(main, head) === head) return this.pe(409, 'up_to_date', 'you have not changed anything yet');
    const open = this.props.openFor(branch);
    if (open) {
      // Rework sonrası yeniden gönderim: sahibe yeni bildirim.
      const owner = this.meta?.ownerId;
      const hadRework = this.props.reviews(open.id).some((r) => r.state === 'changes_requested');
      if (hadRework && owner && owner !== who.id) {
        await deliver(this.env, owner, { actorId: who.id, actorName: who.name, boardId: this.id, boardTitle: this.meta!.title, text: `updated suggestion: ${open.title}`, at: Date.now(), branch }).catch(() => undefined);
      }
      return { proposal: open, updated: true };
    }
    const r = this.props.open({ title: input.title, body: input.body, branch }, who, Date.now());
    if ('error' in r) return r;
    const owner = this.meta?.ownerId;
    if (owner && owner !== who.id) {
      await deliver(this.env, owner, { actorId: who.id, actorName: who.name, boardId: this.id, boardTitle: this.meta!.title, text: `suggested changes: ${r.title}`, at: Date.now(), branch }).catch(() => undefined);
    }
    return { proposal: r, updated: false };
  }

  async propOpen(input: { title: unknown; body: unknown; branch: unknown }, who: { id: string; name: string; role: ProjectRole }): Promise<Proposal | PErr> {
    const g = this.propGate();
    if (g) return g;
    if (!canOpenProposal(who.role)) return this.pe(403, 'read_only', 'opening a proposal needs editor access');
    const branch = typeof input.branch === 'string' ? input.branch : '';
    if (branch === MAIN) return this.pe(400, 'bad_branch', 'you cannot open a proposal for Main');
    if (!this.branchExists(branch)) return this.pe(404, 'no_branch', 'branch not found');
    this.ensureMainBase(who.name, branch);
    const head = this.headOf(branch);
    const main = this.headOf(MAIN);
    if (!head || !main) return this.pe(409, 'no_commit', 'both branches need at least one version');
    if (this.repo.mergeBase(main, head) === head) return this.pe(409, 'up_to_date', 'this branch has no changes that Main does not have');
    return this.props.open({ title: input.title, body: input.body, branch }, who, Date.now());
  }

  private propView(p: Proposal, viewer: { id: string; role: ProjectRole }, policy: { protectMain: boolean; editorSelfMerge: boolean }) {
    const head = p.state === 'merged' ? p.headHash : this.headOf(p.branch);
    const reviews = this.props.reviews(p.id);
    const latest = latestByReviewer(reviews);
    const verdict: Verdict = p.state !== 'open' || !head ? { ok: false, status: 409, code: 'not_open', error: 'proposal is not open' } : mergeVerdict({ role: viewer.role, isAuthor: p.authorId === viewer.id, ...policy, head, reviews: reviews.map((r) => ({ reviewerId: r.reviewerId, state: r.state, head: r.head })) });
    return {
      proposal: p,
      head,
      reviews,
      latest: latest.map((r) => ({ reviewerId: r.reviewerId, reviewerName: r.reviewerName, state: r.state, current: r.head === head })),
      comments: this.props.comments(p.id),
      policy,
      can: {
        comment: p.state === 'open' && canCommentProposal(viewer.role),
        review: p.state === 'open' && canReviewProposal(viewer.role, p.authorId === viewer.id),
        merge: verdict,
        close: p.state === 'open' && (p.authorId === viewer.id || ['owner', 'maintainer'].includes(viewer.role)),
        reopen: p.state === 'closed' && (p.authorId === viewer.id || ['owner', 'maintainer'].includes(viewer.role)),
      },
    };
  }

  async propGet(id: number, viewer: { id: string; role: ProjectRole }, policy: { protectMain: boolean; editorSelfMerge: boolean }) {
    const g = this.propGate();
    if (g) return g;
    const p = this.props.get(id);
    return p ? this.propView(p, viewer, policy) : this.pe(404, 'no_proposal', 'proposal not found');
  }

  /** Önerinin farkı: ana dal ile dalın ortak atasından dalın ucuna. Birleştirilmiş öneride dondurulmuş uçlar. */
  async propDiff(id: number) {
    const g = this.propGate();
    if (g) return g;
    const p = this.props.get(id);
    if (!p) return this.pe(404, 'no_proposal', 'proposal not found');
    let baseH: string | null;
    let headH: string | null;
    if (p.state === 'merged') {
      baseH = p.baseHash;
      headH = p.headHash;
    } else {
      headH = this.headOf(p.branch);
      const main = this.headOf(MAIN);
      baseH = headH && main ? this.repo.forkBase(main, headH) : null;
    }
    const headC = headH ? this.repo.commit(headH) : null;
    if (!headC) return { base: baseH, head: headH, files: [], truncated: false, branchGone: true };
    const baseTree = baseH ? this.repo.commit(baseH)!.tree : null;
    const reg = defaultDiffers();
    const files: { path: string; status: 'new' | 'modified' | 'deleted'; differ: string; result: DiffResult }[] = [];
    // Pano: kartlar
    const boardA = baseTree ? this.repo.content(baseTree) : emptyContent();
    const boardB = this.repo.content(headC.tree);
    const br = reg.run(BOARD_PATH, { path: BOARD_PATH, content: boardA }, { path: BOARD_PATH, content: boardB });
    if (br && br.result.kind === 'board' && (br.result as { entries: unknown[] }).entries.length) files.push({ path: BOARD_PATH, status: 'modified', differ: br.differ.id, result: br.result });
    // Dosyalar
    const fa = baseTree ? this.repo.treeFiles(baseTree) : {};
    const fb = this.repo.treeFiles(headC.tree);
    const all = changes(fa, fb);
    const MAX_FILES_SHOWN = 100;
    const side = (path: string, hash: string | undefined): Side | null => (hash === undefined ? null : { path, text: this.files.body(hash) ?? '' });
    for (const c of all.slice(0, MAX_FILES_SHOWN)) {
      const r = reg.run(c.path, side(c.path, fa[c.path]), side(c.path, fb[c.path]));
      if (r) files.push({ path: c.path, status: c.status, differ: r.differ.id, result: r.result });
    }
    return { base: baseH, head: headH, files, truncated: all.length > MAX_FILES_SHOWN };
  }

  async propComment(id: number, who: { id: string; name: string; role: ProjectRole }, input: { anchor: unknown; body: unknown }): Promise<Comment | PErr> {
    const g = this.propGate();
    if (g) return g;
    const p = this.props.get(id);
    if (!p) return this.pe(404, 'no_proposal', 'proposal not found');
    if (!canCommentProposal(who.role)) return this.pe(403, 'read_only', 'commenting needs commenter access');
    if (p.state !== 'open') return this.pe(409, 'not_open', 'proposal is not open');
    return this.props.addComment(id, who, input.anchor, input.body, this.headOf(p.branch) ?? '', Date.now());
  }

  async propReview(id: number, who: { id: string; name: string; role: ProjectRole }, input: { state: unknown; head: unknown; body: unknown }): Promise<Review | PErr> {
    const g = this.propGate();
    if (g) return g;
    const p = this.props.get(id);
    if (!p) return this.pe(404, 'no_proposal', 'proposal not found');
    if (!canEdit(who.role)) return this.pe(403, 'read_only', 'reviewing needs editor access');
    if (p.authorId === who.id) return this.pe(403, 'own_proposal', 'you cannot review your own proposal');
    if (p.state !== 'open') return this.pe(409, 'not_open', 'proposal is not open');
    const head = this.headOf(p.branch);
    if (!head) return this.pe(409, 'no_commit', 'branch has no versions');
    if (input.head !== head) return this.pe(409, 'head_moved', 'the proposal moved while you were looking; refresh');
    const rv = this.props.addReview(id, who, input.state, head, input.body, Date.now());
    if (!('error' in rv) && rv.state === 'changes_requested' && this.meta) {
      // Rework: öneriyi yapana zil + mail; bağlantı doğrudan kendi öneri dalına gider.
      const note = rv.body.length > 140 ? `${rv.body.slice(0, 137)}...` : rv.body;
      await deliver(this.env, p.authorId, { actorId: who.id, actorName: who.name, boardId: this.id, boardTitle: this.meta.title, text: `requested rework: ${p.title}. ${note}`, at: Date.now(), branch: p.branch }).catch(() => undefined);
    }
    return rv;
  }

  /** Öneriyi yapanın kendi dalında göreceği durum: açık öneri ve (henüz yanıtlanmamış) rework notu. */
  async propMine(branch: string): Promise<{ title: string; rework: { by: string; note: string } | null } | null> {
    if (this.propGate()) return null;
    const p = this.props.openFor(branch);
    if (!p) return null;
    const head = this.headOf(branch);
    const r = latestByReviewer(this.props.reviews(p.id)).find((x) => x.state === 'changes_requested' && x.head === head);
    return { title: p.title, rework: r ? { by: r.reviewerName, note: r.body } : null };
  }

  async propSetState(id: number, who: { id: string; name?: string; role: ProjectRole }, to: 'closed' | 'open', reason?: unknown): Promise<Proposal | PErr> {
    const g = this.propGate();
    if (g) return g;
    const p = this.props.get(id);
    if (!p) return this.pe(404, 'no_proposal', 'proposal not found');
    if (p.authorId !== who.id && !['owner', 'maintainer'].includes(who.role)) return this.pe(403, 'forbidden', 'only the author or maintainers');
    if (!canEdit(who.role)) return this.pe(403, 'read_only', 'editor access required');
    if (to === 'closed' && p.state !== 'open') return this.pe(409, 'not_open', 'proposal is not open');
    if (to === 'open') {
      if (p.state !== 'closed') return this.pe(409, 'not_closed', 'proposal is not closed');
      if (!this.branchExists(p.branch)) return this.pe(409, 'no_branch', 'branch was deleted');
      if (this.props.openFor(p.branch)) return this.pe(409, 'exists', 'there is already an open proposal for this branch');
    }
    this.props.setState(id, to, Date.now(), reason);
    const out = this.props.get(id)!;
    if (to === 'closed' && p.authorId !== who.id && this.meta) {
      // Reddedildi: öneriyi yapana zil; gerekçe varsa metinde.
      const why = out.closeReason ? ` Reason: ${out.closeReason.length > 140 ? `${out.closeReason.slice(0, 137)}...` : out.closeReason}` : '';
      await deliver(this.env, p.authorId, { actorId: who.id, actorName: who.name ?? 'Someone', boardId: this.id, boardTitle: this.meta.title, text: `rejected your suggestion: ${p.title}.${why}`, at: Date.now() }).catch(() => undefined);
    }
    return out;
  }

  /**
   * Birleştirir (CAS): `input.head` önerinin şimdiki ucu değilse 409 head_moved; çakışma kalırsa 409 conflicts ve hiçbir şey
   * uygulanmaz. Pano + dosyalar + "merged" işareti aynı transaction'da.
   */
  async propMerge(id: number, who: { id: string; name: string; role: ProjectRole }, policy: { protectMain: boolean; editorSelfMerge: boolean }, input: { head: unknown; main?: unknown; picks?: Pick[]; filePicks?: Record<string, 'ours' | 'theirs'>; strategy?: Strategy; message?: unknown }) {
    const g = this.propGate();
    if (g) return g;
    const p = this.props.get(id);
    if (!p) return this.pe(404, 'no_proposal', 'proposal not found');
    if (p.state !== 'open') return this.pe(409, 'not_open', 'proposal is not open');
    const head = this.headOf(p.branch);
    if (!head) return this.pe(409, 'no_branch', 'branch not found');
    const v = mergeVerdict({ role: who.role, isAuthor: p.authorId === who.id, ...policy, head, reviews: this.props.reviews(id).map((r) => ({ reviewerId: r.reviewerId, state: r.state, head: r.head })) });
    if (!v.ok && v.status === 403) return this.pe(v.status, v.code, v.error); // yetki her şeyden önce
    if (input.head !== head) return this.pe(409, 'head_moved', 'the proposal moved; review it again');
    if (!v.ok) return this.pe(v.status, v.code, v.error);
    if (typeof input.main === 'string' && input.main !== this.headOf(MAIN)) return this.pe(409, 'ref_moved', 'Main moved ahead');
    const plan = this.planMerge(MAIN, p.branch, input.strategy, input.picks, input.filePicks, true);
    if ('error' in plan) return this.pe(plan.status, 'merge_failed', plan.error);
    if ('upToDate' in plan) return this.pe(409, 'up_to_date', 'this branch has no new changes');
    if ('conflicts' in plan) return { conflict: true as const, conflicts: plan.conflicts, fileConflicts: plan.fileConflicts ?? [] };
    if (!('plan' in plan)) return this.pe(500, 'merge_failed', 'could not build the merge plan');
    const msg = (typeof input.message === 'string' && input.message.trim() ? input.message.trim() : `Proposal #${p.id}: ${p.title}`).slice(0, 500);
    const r = this.applyMerge(MAIN, plan, msg, who.name, (hash) => this.props.markMerged(id, { hash, by: who.name, base: plan.baseHash, head }, Date.now()));
    return { merged: true as const, hash: r.hash, ...(r.fileConflicts ? { fileConflicts: r.fileConflicts } : {}) };
  }

  // ---- proje dosyaları (yalnız kök pano; docs/dosyalar.md) ----

  private isRoot() {
    return !!this.meta && this.meta.rootId === this.id;
  }

  /**
   * Bir dizinin içeriği. `ref`: dal adı (çalışma ağacı, kaydedilmemiş hâl) ya da commit hash'i.
   * `changes`: dal ucuna göre kaydedilmemiş dosya değişiklikleri (yalnız dal için).
   */
  async fileTree(ref: string, dir: string): Promise<{ ref: string; head: string | null; entries: FileEntry[]; changes: Change[]; count: number; usage: number } | VcErr> {
    if (!this.isRoot()) return err('files live on the project root board', 404);
    let map: Record<string, string>;
    let head: string | null;
    let diff: Change[] = [];
    if (HASH.test(ref)) {
      const c = this.repo.commit(ref);
      if (!c) return err('no such commit', 404);
      map = this.repo.treeFiles(c.tree);
      head = ref;
    } else {
      if (!this.branchExists(ref)) return err('no such branch', 404);
      map = this.files.list(ref);
      head = this.headOf(ref);
      const headC = head ? this.repo.commit(head) : null;
      diff = changes(headC ? this.repo.treeFiles(headC.tree) : {}, map);
    }
    const prefix = dir ? `${dir}/` : '';
    if (dir && !Object.keys(map).some((p) => p.startsWith(prefix))) return err('no such directory', 404);
    const dirs = new Map<string, number>();
    const entries: FileEntry[] = [];
    for (const [p, h] of Object.entries(map)) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash === -1) entries.push({ name: rest, path: p, kind: 'blob', hash: h, size: this.files.size(h) });
      else dirs.set(rest.slice(0, slash), (dirs.get(rest.slice(0, slash)) ?? 0) + 1);
    }
    for (const [name, n] of dirs) entries.push({ name, path: prefix + name, kind: 'tree', count: n });
    entries.sort((a, b) => (a.kind === b.kind ? (a.name < b.name ? -1 : 1) : a.kind === 'tree' ? -1 : 1));
    return { ref, head, entries, changes: diff, count: Object.keys(map).length, usage: this.files.usage() };
  }

  /** Dosyayı dalın çalışma ağacına yazar (kaydedilmemiş; commit pano ile birlikte alır). */
  async filePut(br: string, path: string, bytes: Uint8Array, by?: { id: string; name: string }): Promise<Putted | FileErr | VcErr> {
    if (!this.isRoot()) return err('files live on the project root board', 404);
    if (!this.branchExists(br)) return err('no such branch', 404);
    const r = this.ctx.storage.transactionSync(() => this.files.put(br, path, bytes));
    if (by && !('error' in r)) await this.noteWrite(by.id, by.name, path);
    return r;
  }

  async fileDelete(br: string, path: string): Promise<{ ok: true } | VcErr> {
    if (!this.isRoot()) return err('files live on the project root board', 404);
    if (!this.branchExists(br)) return err('no such branch', 404);
    return this.files.remove(br, path) ? { ok: true } : err('no such file', 404);
  }

  /** Ham gövde (raw ucu için): yalnız bu projenin depoladığı metin nesneleri. */
  async fileBody(hash: string): Promise<{ text: string; size: number } | VcErr> {
    if (!this.isRoot() || !HASH.test(hash)) return err('not found', 404);
    const text = this.files.body(hash);
    return text === null ? err('not found', 404) : { text, size: this.files.size(hash) };
  }

  // ---- WebSocket ----

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    if (!this.meta) return new Response('no such board', { status: 404 });
    const br = req.headers.get('X-Pano-Branch') || MAIN;
    if (!this.entry(br)) return new Response('no such branch', { status: 404 });
    const dec = (h: string) => decodeURIComponent(req.headers.get(h) ?? '');
    const role = dec('X-Pano-Role');
    if (!isRole(role)) return new Response('forbidden', { status: 403 }); // Worker rolü ProjectDO'dan okuyup ekler; yoksa bağlantı kurulmaz
    const session: Session = { client: '', user: dec('X-Pano-User'), name: dec('X-Pano-Name'), avatar: dec('X-Pano-Avatar') || undefined, hello: false, br, role, suggest: req.headers.get('X-Pano-Suggest') === '1' && isSuggestBranch(br) };
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment(session);
    if (session.user) this.sql.exec(`UPDATE visits SET left_at = NULL WHERE user = ?`, session.user); // geri döndü: ziyaret sürüyor
    return new Response(null, { status: 101, webSocket: pair[0], headers: { 'Sec-WebSocket-Protocol': 'pano.v1' } });
  }

  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* bağlantı kopmuş; webSocketClose halleder */
    }
  }

  /** `br` verilirse yalnız o dalda bağlı olanlara; verilmezse hepsine. */
  private broadcast(msg: ServerMsg, except?: WebSocket, br?: string) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      const s = ws.deserializeAttachment() as Session | null;
      if (!s?.hello || (br !== undefined && s.br !== br)) continue;
      try {
        ws.send(data);
      } catch {
        /* yoksay */
      }
    }
  }

  private sessions(): Session[] {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const s = ws.deserializeAttachment() as Session | null;
      return s ? [s] : [];
    });
  }

  private peers(br: string): Peer[] {
    const seen = new Map<string, Peer>();
    for (const s of this.sessions()) {
      if (s.hello && s.br === br && !seen.has(s.user)) seen.set(s.user, { key: s.user, name: s.name, ...(s.avatar ? { avatarUrl: s.avatar } : {}) });
    }
    return [...seen.values()];
  }

  /** Bağlantı başına mesaj sınırı (bellekte): saniyede 150, ani 300. Aşan bağlantı kapatılır; istemci yeniden bağlanıp bekleyen op'ları yollar. */
  private buckets = new WeakMap<WebSocket, Bucket>();

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    let bucket = this.buckets.get(ws);
    if (!bucket) this.buckets.set(ws, (bucket = new Bucket(300, 150)));
    if (!bucket.take()) {
      ws.close(1008, 'rate limited');
      return;
    }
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
        // Rol yalnız sunucuda (el sıkışmada ProjectDO'dan) belirlenir; salt okunur bağlantının op'u reddedilir.
        if (!canEdit(session.role)) {
          this.send(ws, { t: 'reject', cs: typeof msg.cs === 'number' ? msg.cs : 0, reason: 'read only' });
          return;
        }
        return this.onTxn(ws, session, msg.cs, msg.ops);
      case 'cursor':
        if (msg.x === null || msg.y === null || (Number.isFinite(msg.x) && Number.isFinite(msg.y)))
          this.broadcast(
            {
              t: 'cursor',
              key: session.user,
              name: session.name,
              x: msg.x,
              y: msg.y,
              ...(CURSOR_KINDS.includes(msg.k as CursorKind) ? { k: msg.k } : {}),
            },
            ws,
            session.br,
          );
        return;
      case 'ink': {
        // Geçici kalem izi: doğrulanır, aynı daldakilere yayılır, saklanmaz.
        if (!canEdit(session.role)) return;
        const strokes = validInk(msg.scope, msg.strokes);
        if (strokes) this.broadcast({ t: 'ink', key: session.user, name: session.name, scope: msg.scope, strokes }, ws, session.br);
        return;
      }
      case 'rename':
        if (typeof msg.title === 'string' && canEdit(session.role) && !session.suggest) await this.rename(msg.title);
        return;
      default:
        return; // knock/admit/... M7 parça 3'te (kapı)
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    const s = ws.deserializeAttachment() as Session | null;
    if (s) ws.serializeAttachment({ ...s, hello: false, gone: true }); // gidenin kendisi artık "burada" sayılmaz
    try {
      ws.close(code === 1005 ? 1000 : code);
    } catch {
      /* zaten kapalı */
    }
    if (s) this.broadcast({ t: 'presence', peers: this.peers(s.br) }, undefined, s.br);
    this.dropIdle();
    // Kişinin bu panoda başka bağlantısı kalmadıysa 2 dakikalık bekleme başlar.
    if (s?.user && !this.ctx.getWebSockets().some((o) => { const a = o.deserializeAttachment() as Session | null; return a?.user === s.user && !a.gone; })) {
      this.sql.exec(`UPDATE visits SET left_at = ? WHERE user = ? AND left_at IS NULL`, Date.now(), s.user);
      this.schedule();
    }
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws, 1011);
  }

  private onHello(ws: WebSocket, session: Session, msg: Extract<ClientMsg, { t: 'hello' }>) {
    const e = this.entry(session.br);
    if (!e || msg.v !== PROTOCOL_VERSION || typeof msg.client !== 'string' || !NODE_ID.test(msg.client)) {
      this.send(ws, { t: 'error', reason: 'bad hello' });
      return;
    }
    session.client = msg.client;
    session.hello = true;
    ws.serializeAttachment(session);
    // Geçmişte kimliği ada çevirmek için: yazabilen herkesin son görünen adı.
    if (canEdit(session.role) && session.user && !session.suggest)
      this.sql.exec(`INSERT OR REPLACE INTO people (user, name, avatar, at) VALUES (?, ?, ?, ?)`, session.user, session.name || 'Someone', session.avatar ?? null, Date.now());
    const since = typeof msg.since === 'number' ? msg.since : null;
    const base = { v: PROTOCOL_VERSION, seq: e.seq, you: session.user, role: session.role ?? 'viewer', board: this.boardMeta() };
    let delta: Commit[] | null = null;
    if (since !== null && since <= e.seq && e.seq - since <= MAX_DELTA) {
      const rows = this.sql.exec<{ seq: number; client: string; user: string; cs: number; at: number; ops: string; big: number }>(`SELECT * FROM commits WHERE br = ? AND seq > ? ORDER BY seq`, session.br, since).toArray();
      if (!rows.some((r) => r.big)) delta = rows.map((r): Commit => ({ seq: r.seq, client: r.client, user: r.user, cs: r.cs, at: r.at, ops: JSON.parse(r.ops) as Op[] }));
    }
    if (delta) this.send(ws, { t: 'sync', ...base, mode: 'delta', commits: delta });
    else this.send(ws, { t: 'sync', ...base, mode: 'snapshot', state: e.doc.toJSON() });
    this.broadcast({ t: 'presence', peers: this.peers(session.br) }, undefined, session.br);
  }

  private onTxn(ws: WebSocket, session: Session, cs: number, ops: Op[]) {
    const e = this.entry(session.br);
    if (!e) return;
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
    const bad = validateTxn(e.doc, ops, { client: session.client, now });
    if (bad) {
      this.send(ws, { t: 'reject', cs, reason: bad });
      return;
    }
    const touches: Touch[] = [];
    for (const op of ops) touches.push(...e.doc.apply(op));
    const commit: Commit = { seq: e.seq + 1, client: session.client, user: session.user, cs, at: now, ops };
    this.ctx.storage.transactionSync(() => {
      this.persist(session.br, e.doc, touches);
      this.sql.exec(`INSERT INTO commits (br, seq, client, user, cs, at, ops) VALUES (?, ?, ?, ?, ?, ?, ?)`, session.br, commit.seq, commit.client, commit.user, cs, now, JSON.stringify(ops));
      this.sql.exec(`INSERT OR REPLACE INTO clients (client, cs, at) VALUES (?, ?, ?)`, session.client, cs, now);
      this.sql.exec(`DELETE FROM clients WHERE at < ?`, now - CLIENT_TTL_MS);
    });
    e.seq = commit.seq;
    this.broadcast({ t: 'commit', commit }, undefined, session.br);
    if (!session.suggest) void this.noteWrite(session.user, session.name, undefined, now); // öneri dalı sahibe ziyaret bildirimi açmaz; öneri gönderilince bildirim gider
  }

  // ---- ziyaretler: bir kişinin bir panodaki yazma serisi tek bildirim olur ----

  /** Sahibi dışındakinin yazısı ziyareti açar ya da uzatır (her vuruş için ayrı satır yok: tek satır güncellenir). */
  private async noteWrite(user: string, name: string, file?: string, at = Date.now()) {
    const owner = this.meta?.ownerId;
    if (!owner || !user || user === owner) return;
    const now = at;
    const row = this.sql.exec<{ files: string }>(`SELECT files FROM visits WHERE user = ?`, user).toArray()[0];
    const files = row ? (JSON.parse(row.files) as string[]) : [];
    if (file && !files.includes(file) && files.length < 200) files.push(file);
    this.sql.exec(
      `INSERT INTO visits (user, name, started, last_write, left_at, files) VALUES (?, ?, ?, ?, NULL, ?)
       ON CONFLICT(user) DO UPDATE SET name = excluded.name, last_write = excluded.last_write, files = excluded.files, left_at = NULL`,
      user, name || 'Someone', now, now, JSON.stringify(files),
    );
    // Dosya yükleme bağlantısız (REST) gelir: bağlantısı yoksa çıkış sayacı hemen başlar.
    if (file && !this.ctx.getWebSockets().some((w) => { const a = w.deserializeAttachment() as Session | null; return a?.user === user && !a.gone; })) this.sql.exec(`UPDATE visits SET left_at = ? WHERE user = ?`, now, user);
    this.schedule();
  }

  /** Alarmı en yakın kapanma anına kurar. */
  private schedule() {
    const rows = this.sql.exec<{ last_write: number; left_at: number | null }>(`SELECT last_write, left_at FROM visits`).toArray();
    if (!rows.length) return;
    const next = Math.min(...rows.map((r) => dueAt({ lastWrite: r.last_write, leftAt: r.left_at })));
    void this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }

  async alarm() {
    await this.sweep(Date.now());
  }

  /** Vadesi gelen ziyaretleri kapatır: özet çıkarılır, sahibine teslim edilir. Kapatılan sayısını döner. */
  async sweep(now: number): Promise<number> {
    const rows = this.sql.exec<{ user: string; name: string; started: number; last_write: number; left_at: number | null; files: string }>(`SELECT * FROM visits`).toArray();
    let closed = 0;
    for (const v of rows) {
      if (dueAt({ lastWrite: v.last_write, leftAt: v.left_at }) > now) continue;
      this.sql.exec(`DELETE FROM visits WHERE user = ?`, v.user);
      closed++;
      const owner = this.meta?.ownerId;
      if (!owner || !this.meta) continue;
      const ops = this.sql
        .exec<{ ops: string }>(`SELECT ops FROM commits WHERE user = ? AND at >= ? AND big = 0 ORDER BY at, seq`, v.user, v.started)
        .toArray()
        .flatMap((r) => {
          try {
            const o = JSON.parse(r.ops) as Op[];
            return Array.isArray(o) ? [o] : [];
          } catch {
            return [];
          }
        });
      const counts = countVisit(ops, (id) => this.entry(MAIN)?.doc.cards.get(id)?.kind ?? [...this.branches.values()].map((b) => b.doc.cards.get(id)?.kind).find(Boolean), (JSON.parse(v.files) as string[]).length);
      const text = sentence(v.name, this.meta.title, counts);
      if (text) await deliver(this.env, owner, { actorId: v.user, actorName: v.name, boardId: this.id, boardTitle: this.meta.title, text, at: now }).catch(() => undefined);
    }
    this.schedule();
    return closed;
  }

  /** Op'ların dokunduğu satırları yazar (tüm durumu değil). */
  private persist(br: string, doc: Doc, touches: Touch[]) {
    for (const t of touches) {
      if (t.obj === 'c') {
        const c = doc.cards.get(t.id);
        if (!c) continue;
        if (t.row) this.sql.exec(`INSERT OR REPLACE INTO cards (br, id, kind, created, deleted) VALUES (?, ?, ?, ?, ?)`, br, c.id, c.kind, c.created, c.deleted);
        for (const f of t.fields) this.putField(br, 'c', c.id, f, c.fields[f]);
        if (t.y) this.putY(br, c.id, t.y);
      } else {
        const e = doc.edges.get(t.id);
        if (!e) continue;
        if (t.row) this.sql.exec(`INSERT OR REPLACE INTO edges (br, id, src, dst, created, deleted) VALUES (?, ?, ?, ?, ?, ?)`, br, e.id, e.from, e.to, e.created, e.deleted);
        for (const f of t.fields) this.putField(br, 'e', e.id, f, e.fields[f]);
      }
    }
  }

  private putField(br: string, obj: 'c' | 'e', id: string, name: string, f: { v: unknown; s: string } | undefined) {
    if (!f) return;
    this.sql.exec(`INSERT OR REPLACE INTO fields (br, obj, id, name, v, s) VALUES (?, ?, ?, ?, ?, ?)`, br, obj, id, name, JSON.stringify(f.v ?? null), f.s);
  }

  /** Yjs listesi: ekleme tek satır, sıfırlama sil + yeniden yaz. */
  private putY(br: string, id: string, y: NonNullable<Touch['y']>) {
    if (y.add !== undefined) {
      const idx = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM yupd WHERE br = ? AND id = ? AND field = ?`, br, id, y.field).one().n;
      this.sql.exec(`INSERT OR REPLACE INTO yupd (br, id, field, idx, data) VALUES (?, ?, ?, ?, ?)`, br, id, y.field, idx, y.add);
    } else {
      this.sql.exec(`DELETE FROM yupd WHERE br = ? AND id = ? AND field = ?`, br, id, y.field);
      (y.reset ?? []).forEach((d, i) => this.sql.exec(`INSERT INTO yupd (br, id, field, idx, data) VALUES (?, ?, ?, ?, ?)`, br, id, y.field, i, d));
    }
  }
}
