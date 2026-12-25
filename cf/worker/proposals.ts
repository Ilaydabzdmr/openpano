// Öneriler (proposal): bir dalın ana panoya birleştirilmesi için istek, inceleme ve yorumlar.
// Kök panonun Durable Object'inde yaşar (yeni migration/binding yok; tablolar tembel kurulur).
// Cloudflare'e bağımlı değil (yalnız `exec` bekler): vitest'te node:sqlite ile denenir.
//   proposal  bir öneri: başlık, açıklama, kaynak dal, durum (open | merged | closed)
//   review    onay ya da değişiklik isteği; hangi kafaya (head) verildiği saklanır
//   comment   çapalı yorum (satır / kart / dosya) ya da genel yorum
// Birleştirmenin kendisi (pano + dosyalar) board.ts'tedir; burası kayıt tutar.

import type { Anchor } from '../shared/differ';
import type { ReviewState } from '../shared/proposalRules';
import type { Sql } from './files';

export type PState = 'open' | 'merged' | 'closed';
export type Proposal = {
  id: number;
  title: string;
  body: string;
  branch: string;
  authorId: string;
  authorName: string;
  state: PState;
  created: number;
  updated: number;
  mergedHash: string | null;
  mergedBy: string | null;
  mergedAt: number | null;
  /** Birleştirilince dondurulan fark uçları (sonradan dal ilerlese de öneri aynı farkı gösterir). */
  baseHash: string | null;
  headHash: string | null;
  /** Reddedilirken yazılan isteğe bağlı gerekçe (boşsa null). */
  closeReason: string | null;
};
export type Review = { id: number; proposalId: number; reviewerId: string; reviewerName: string; state: ReviewState; head: string; body: string; at: number };
export type Comment = { id: number; proposalId: number; authorId: string; authorName: string; anchor: Anchor | null; body: string; head: string; at: number };
export type PErr = { error: string; status: number; code: string };
export const isPErr = (r: unknown): r is PErr => typeof r === 'object' && r !== null && 'status' in r && 'code' in r && 'error' in r;
const fail = (status: number, code: string, error: string): PErr => ({ status, code, error });

export const TITLE_MAX = 120;
export const BODY_MAX = 5000;
export const COMMENT_MAX = 2000;
export const REASON_MAX = 500;
const MAX_COMMENTS = 500;

const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Gelen çapayı doğrular; geçersizse null (genel yorum için `undefined`/null gelir, ayrı ele alınır). */
export const parseAnchor = (v: unknown): Anchor | null | 'bad' => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object') return 'bad';
  const a = v as Record<string, unknown>;
  const path = (x: unknown) => typeof x === 'string' && x.length >= 1 && x.length <= 300;
  if (a.t === 'line' && path(a.path) && (a.side === 'a' || a.side === 'b') && Number.isInteger(a.line) && (a.line as number) >= 1 && (a.line as number) <= 1_000_000) return { t: 'line', path: a.path as string, side: a.side, line: a.line as number };
  if (a.t === 'card' && typeof a.id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(a.id)) return { t: 'card', id: a.id };
  if (a.t === 'file' && path(a.path)) return { t: 'file', path: a.path as string };
  return 'bad';
};

export class ProposalStore {
  constructor(private sql: Sql) {}

  init() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS proposal (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL, branch TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, merged_hash TEXT, merged_by TEXT, merged_at INTEGER, base_hash TEXT, head_hash TEXT)`);
    if (!this.rows<{ name: string }>(`PRAGMA table_info(proposal)`).some((c) => c.name === 'close_reason')) this.sql.exec(`ALTER TABLE proposal ADD COLUMN close_reason TEXT`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS review (id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, reviewer_id TEXT NOT NULL, reviewer_name TEXT NOT NULL, state TEXT NOT NULL, head TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS comment (id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL, anchor TEXT, body TEXT NOT NULL, head TEXT NOT NULL, at INTEGER NOT NULL)`);
  }

  private rows<T>(q: string, ...b: unknown[]): T[] {
    return this.sql.exec(q, ...b).toArray() as T[];
  }

  private static prop(r: any): Proposal {
    return { id: r.id, title: r.title, body: r.body, branch: r.branch, authorId: r.author_id, authorName: r.author_name, state: r.state, created: r.created, updated: r.updated, mergedHash: r.merged_hash, mergedBy: r.merged_by, mergedAt: r.merged_at, baseHash: r.base_hash, headHash: r.head_hash, closeReason: r.close_reason ?? null };
  }

  get(id: number): Proposal | null {
    const r = this.rows(`SELECT * FROM proposal WHERE id = ?`, id)[0];
    return r ? ProposalStore.prop(r) : null;
  }

  list(state?: PState): Proposal[] {
    const rows = state ? this.rows(`SELECT * FROM proposal WHERE state = ? ORDER BY id DESC LIMIT 200`, state) : this.rows(`SELECT * FROM proposal ORDER BY id DESC LIMIT 200`);
    return rows.map(ProposalStore.prop);
  }

  openFor(branch: string): Proposal | null {
    const r = this.rows(`SELECT * FROM proposal WHERE branch = ? AND state = 'open' LIMIT 1`, branch)[0];
    return r ? ProposalStore.prop(r) : null;
  }

  open(input: { title: unknown; body: unknown; branch: string }, author: { id: string; name: string }, now: number): Proposal | PErr {
    const title = clip(input.title, TITLE_MAX);
    if (!title) return fail(400, 'bad_title', 'title is required');
    if (this.openFor(input.branch)) return fail(409, 'exists', 'there is already an open proposal for this branch');
    const row = this.rows<{ id: number }>(
      `INSERT INTO proposal (title, body, branch, author_id, author_name, state, created, updated) VALUES (?, ?, ?, ?, ?, 'open', ?, ?) RETURNING id`,
      title,
      clip(input.body, BODY_MAX),
      input.branch,
      author.id,
      author.name,
      now,
      now,
    )[0];
    return this.get(row.id)!;
  }

  setState(id: number, state: PState, now: number, reason?: unknown) {
    // Kapatırken gerekçe yazılır; yeniden açılınca silinir.
    const why = state === 'closed' ? clip(reason, REASON_MAX) || null : null;
    this.sql.exec(`UPDATE proposal SET state = ?, updated = ?, close_reason = ? WHERE id = ?`, state, now, why, id);
  }

  markMerged(id: number, m: { hash: string; by: string; base: string | null; head: string }, now: number) {
    this.sql.exec(`UPDATE proposal SET state = 'merged', updated = ?, merged_hash = ?, merged_by = ?, merged_at = ?, base_hash = ?, head_hash = ? WHERE id = ?`, now, m.hash, m.by, now, m.base, m.head, id);
  }

  touch(id: number, now: number) {
    this.sql.exec(`UPDATE proposal SET updated = ? WHERE id = ?`, now, id);
  }

  // ---- review ----

  reviews(pid: number): Review[] {
    return this.rows<any>(`SELECT * FROM review WHERE pid = ? ORDER BY id`, pid).map((r) => ({ id: r.id, proposalId: r.pid, reviewerId: r.reviewer_id, reviewerName: r.reviewer_name, state: r.state, head: r.head, body: r.body, at: r.at }));
  }

  addReview(pid: number, who: { id: string; name: string }, state: unknown, head: string, body: unknown, now: number): Review | PErr {
    if (state !== 'approved' && state !== 'changes_requested') return fail(400, 'bad_state', 'decision must be approved or changes_requested');
    const text = clip(body, COMMENT_MAX);
    if (state === 'changes_requested' && !text) return fail(400, 'bad_body', 'add a short note when requesting changes');
    const row = this.rows<{ id: number }>(`INSERT INTO review (pid, reviewer_id, reviewer_name, state, head, body, at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`, pid, who.id, who.name, state, head, text, now)[0];
    this.touch(pid, now);
    return this.reviews(pid).find((r) => r.id === row.id)!;
  }

  // ---- comment ----

  comments(pid: number): Comment[] {
    return this.rows<any>(`SELECT * FROM comment WHERE pid = ? ORDER BY id`, pid).map((r) => ({ id: r.id, proposalId: r.pid, authorId: r.author_id, authorName: r.author_name, anchor: r.anchor ? (JSON.parse(r.anchor) as Anchor) : null, body: r.body, head: r.head, at: r.at }));
  }

  addComment(pid: number, who: { id: string; name: string }, anchor: unknown, body: unknown, head: string, now: number): Comment | PErr {
    const text = clip(body, COMMENT_MAX);
    if (!text) return fail(400, 'bad_body', 'comment cannot be empty');
    const a = parseAnchor(anchor);
    if (a === 'bad') return fail(400, 'bad_anchor', 'invalid anchor');
    if ((this.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM comment WHERE pid = ?`, pid)[0]?.n ?? 0) >= MAX_COMMENTS) return fail(409, 'too_many', `a proposal can have at most ${MAX_COMMENTS} comments`);
    const row = this.rows<{ id: number }>(`INSERT INTO comment (pid, author_id, author_name, anchor, body, head, at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`, pid, who.id, who.name, a ? JSON.stringify(a) : null, text, head, now)[0];
    this.touch(pid, now);
    return this.comments(pid).find((c) => c.id === row.id)!;
  }

  commentCount(pid: number): number {
    return this.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM comment WHERE pid = ?`, pid)[0]?.n ?? 0;
  }
}
