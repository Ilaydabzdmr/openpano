// Proje durumu ve kuralları: üyelik, davet linkleri, ayarlar, denetim kaydı. Cloudflare'e bağımlı DEĞİL
// (yalnız `exec` bekler); bu yüzden vitest'te node:sqlite ile denenir. ProjectDO bunu sarar ve rol
// değişince açık WebSocket'leri kapatır.
//
// Davet jetonu: `<projeId>.<32 bayt rastgele, base64url>`. Veritabanında yalnız jetonun SHA-256 özeti durur;
// düz jeton yalnız oluşturma yanıtında vardır.

import { canManage, canRemove, canSetRole, INVITE_ROLES, isInviteRole, isRole, type InviteRole, type ProjectRole } from '../shared/roles';
import { sha256 } from '../shared/sha256';

/** `SqlStorage` ile aynı biçimli en küçük arayüz. */
export type Sql = { exec(query: string, ...bindings: any[]): { toArray(): any[]; one(): any } };

export type Fail = { error: string; status: number; code?: string };
export type Res<T> = T | Fail;
export const isFail = (r: unknown): r is Fail => typeof r === 'object' && r !== null && 'error' in r && 'status' in r;
const fail = (error: string, status: number, code?: string): Fail => (code ? { error, status, code } : { error, status });

export const DAY = 24 * 3600 * 1000;
export const DEFAULT_INVITE_DAYS = 7;
export const MAX_INVITE_DAYS = 30;
export const MAX_INVITE_USES = 1000;
const MAX_NAME = 200;
/** Yeni projede ad ve açıklama sınırları (arayüzle aynı). */
export const MAX_PROJECT_NAME = 60;
export const MAX_DESCRIPTION = 280;
export const MAX_NOTE = 200;
/** Reddedilen kişi bu kadar reddedildikten sonra yeniden istek atamaz (tek tanım; sunucu kuralı). */
export const MAX_JOIN_REJECTIONS = 3;

export type ProjectInfo = {
  id: string;
  name: string;
  slug: string;
  visibility: 'private' | 'public';
  description: string;
  defaultBranch: string;
  ownerId: string;
  /** Ana dal koruması: şimdilik yalnız alan; zorlama 8c'de. */
  protectMain: boolean;
  /** Editor kendi önerisini birleştirebilir mi (8c'de kullanılır). */
  editorSelfMerge: boolean;
  createdAt: number;
  updatedAt: number;
};
export type JoinStatus = 'none' | 'pending' | 'rejected' | 'blocked';
/** Ana sayfa ve proje sayfasının kullandığı ortak biçim (docs/ana-sayfa-tasarim.md §8). */
export type ProjectSummary = {
  id: string; name: string; description: string; visibility: 'private' | 'public'; owner: { id: string; name: string };
  boardCount: number; updatedAt: number; myRole: ProjectRole | null; joinStatus: JoinStatus | null;
};
export type JoinRequestInfo = { id: string; userId: string; name: string; note: string; createdAt: number };
export type Member = { userId: string; name: string; role: ProjectRole; addedBy: string | null; createdAt: number };
export type InviteState = 'active' | 'expired' | 'revoked' | 'used';
export type InviteInfo = { id: string; role: InviteRole; createdBy: string; expiresAt: number; maxUses: number | null; uses: number; revokedAt: number | null; createdAt: number; state: InviteState };
export type BoardRow = { id: string; parentId: string | null; title: string };

type InviteRow = { id: string; token_hash: string; role: InviteRole; created_by: string; expires_at: number; max_uses: number | null; uses: number; revoked_at: number | null; created_at: number };

export const slugify = (s: string) =>
  s
    .replace(/İ/g, 'i')
    .toLowerCase()
    .replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'proje';

const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const hashToken = (token: string) => sha256(new TextEncoder().encode(token));

/** Jetonun proje kimliği (ilk parça); biçim bozuksa null. */
export const tokenProject = (token: string): string | null => {
  const m = /^([A-Za-z0-9_-]{1,64})\.[A-Za-z0-9_-]{43}$/.exec(token);
  return m ? m[1] : null;
};

export const inviteState = (l: { expires_at: number; max_uses: number | null; uses: number; revoked_at: number | null }, now: number): InviteState =>
  l.revoked_at !== null ? 'revoked' : l.expires_at <= now ? 'expired' : l.max_uses !== null && l.uses >= l.max_uses ? 'used' : 'active';

export class ProjectStore {
  constructor(
    private sql: Sql,
    private now: () => number = Date.now,
  ) {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS project (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, visibility TEXT NOT NULL DEFAULT 'private',
        default_branch TEXT NOT NULL DEFAULT 'main', owner_id TEXT NOT NULL,
        forked_from_project TEXT, forked_from_commit TEXT,
        protect_main INTEGER NOT NULL DEFAULT 0, protect_main_manual INTEGER NOT NULL DEFAULT 0, editor_self_merge INTEGER NOT NULL DEFAULT 0,
        migrated_from TEXT, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS join_request (
        user_id TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL, rejections INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS membership (
        user_id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, added_by TEXT, created_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS invite_link (
        token_hash TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, role TEXT NOT NULL, created_by TEXT NOT NULL,
        expires_at INTEGER NOT NULL, max_uses INTEGER, uses INTEGER NOT NULL DEFAULT 0, revoked_at INTEGER, created_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS invite_email (id TEXT PRIMARY KEY, email TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS board (id TEXT PRIMARY KEY, parent_board_id TEXT, title TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT);
    `);
    // 8a'dan kalan tablolara sütun ekle (varsa hata verir, yok sayılır).
    for (const col of [`description TEXT NOT NULL DEFAULT ''`, `updated_at INTEGER NOT NULL DEFAULT 0`]) {
      try {
        this.sql.exec(`ALTER TABLE project ADD COLUMN ${col}`);
      } catch {
        /* sütun zaten var */
      }
    }
  }

  private rows<T>(q: string, ...b: unknown[]): T[] {
    return this.sql.exec(q, ...b).toArray() as T[];
  }
  private audit(actor: string, action: string, target: string | null = null, detail: unknown = null) {
    this.sql.exec(`INSERT INTO audit (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)`, this.now(), actor, action, target, detail === null ? null : JSON.stringify(detail));
  }

  // ---- kurulum ----

  ready(): boolean {
    return this.rows(`SELECT 1 FROM project`).length > 0;
  }

  /** Projeyi kurar (idempotent: kuruluysa dokunmaz). `migratedFrom`: tembel taşımada kaynak pano kimliği. */
  create(p: { id: string; name: string; ownerId: string; ownerName: string; migratedFrom?: string; visibility?: 'private' | 'public'; description?: string }): void {
    if (this.ready()) return;
    const t = this.now();
    const name = p.name.trim().slice(0, MAX_NAME) || 'Untitled project';
    this.sql.exec(
      `INSERT INTO project (id, name, slug, visibility, description, owner_id, migrated_from, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id, name, slugify(name), p.visibility === 'public' ? 'public' : 'private', (p.description ?? '').trim().slice(0, MAX_DESCRIPTION), p.ownerId, p.migratedFrom ?? null, t, t,
    );
    this.sql.exec(`INSERT INTO membership (user_id, name, role, added_by, created_at) VALUES (?, ?, 'owner', NULL, ?)`, p.ownerId, p.ownerName.slice(0, 80), t);
    this.audit(p.ownerId, p.migratedFrom ? 'project.migrate' : 'project.create', p.id);
  }

  info(): ProjectInfo | null {
    const r = this.rows<{ id: string; name: string; slug: string; visibility: 'private' | 'public'; description: string; default_branch: string; owner_id: string; protect_main: number; editor_self_merge: number; created_at: number; updated_at: number }>(`SELECT * FROM project`)[0];
    return r && { id: r.id, name: r.name, slug: r.slug, visibility: r.visibility, description: r.description, defaultBranch: r.default_branch, ownerId: r.owner_id, protectMain: !!r.protect_main, editorSelfMerge: !!r.editor_self_merge, createdAt: r.created_at, updatedAt: r.updated_at || r.created_at };
  }

  migratedFrom(): string | null {
    return this.rows<{ migrated_from: string | null }>(`SELECT migrated_from FROM project`)[0]?.migrated_from ?? null;
  }

  role(userId: string): ProjectRole | null {
    const r = this.rows<{ role: string }>(`SELECT role FROM membership WHERE user_id = ?`, userId)[0]?.role;
    return isRole(r) ? r : null;
  }

  /** Ayarlar (yalnız owner): ad, açıklama, ana dal koruması, editor kendi önerisini birleştirir mi. Görünürlük sonradan değişmez (ayrı iş). */
  update(actor: string, patch: { name?: unknown; description?: unknown; protectMain?: unknown; editorSelfMerge?: unknown; visibility?: unknown }): Res<ProjectInfo> {
    if (this.role(actor) !== 'owner') return fail('only the owner can change settings', 403);
    if (patch.visibility !== undefined && patch.visibility !== this.info()?.visibility) return fail('visibility cannot be changed yet', 400);
    if (typeof patch.description === 'string') this.sql.exec(`UPDATE project SET description = ?`, patch.description.trim().slice(0, MAX_DESCRIPTION));
    if (typeof patch.name === 'string') {
      const name = patch.name.trim().slice(0, MAX_NAME);
      if (!name) return fail('bad name', 400);
      this.sql.exec(`UPDATE project SET name = ?, slug = ?`, name, slugify(name));
    }
    if (typeof patch.protectMain === 'boolean') this.sql.exec(`UPDATE project SET protect_main = ?, protect_main_manual = 1`, patch.protectMain ? 1 : 0);
    if (typeof patch.editorSelfMerge === 'boolean') this.sql.exec(`UPDATE project SET editor_self_merge = ?`, patch.editorSelfMerge ? 1 : 0);
    this.touch();
    this.audit(actor, 'project.update', null, patch);
    return this.info()!;
  }

  private touch() {
    this.sql.exec(`UPDATE project SET updated_at = ?`, this.now());
  }

  /** Worker için: proje var mı, görünürlüğü ne, bu kullanıcının rolü ne (girişsizde null). */
  access(userId: string | null): { ready: boolean; role: ProjectRole | null; visibility: 'private' | 'public' | null } {
    const info = this.info();
    return { ready: !!info, role: userId ? this.role(userId) : null, visibility: info?.visibility ?? null };
  }

  // ---- üyeler ----

  members(): Member[] {
    return this.rows<{ user_id: string; name: string; role: ProjectRole; added_by: string | null; created_at: number }>(
      `SELECT * FROM membership ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'maintainer' THEN 1 WHEN 'editor' THEN 2 WHEN 'commenter' THEN 3 ELSE 4 END, created_at`,
    ).map((m) => ({ userId: m.user_id, name: m.name, role: m.role, addedBy: m.added_by, createdAt: m.created_at }));
  }

  setRole(actor: string, target: string, next: unknown): Res<{ from: ProjectRole; to: ProjectRole }> {
    const me = this.role(actor);
    if (!canManage(me)) return fail('forbidden', 403);
    const cur = this.role(target);
    if (!cur) return fail('no such member', 404);
    if (!isRole(next)) return fail('bad role', 400);
    if (!canSetRole(me!, cur, next)) return fail('forbidden', 403);
    this.sql.exec(`UPDATE membership SET role = ? WHERE user_id = ?`, next, target);
    this.audit(actor, 'member.role', target, { from: cur, to: next });
    return { from: cur, to: next };
  }

  /** Üyeyi çıkarır. Kişi kendini de çıkarabilir (owner hariç). Owner'ı kimse çıkaramaz. */
  removeMember(actor: string, target: string): Res<{ removed: ProjectRole }> {
    const me = this.role(actor);
    const cur = this.role(target);
    if (!me) return fail('forbidden', 403);
    if (!cur) return fail('no such member', 404);
    if (cur === 'owner') return fail('owner cannot be removed', 403);
    if (actor !== target && !canRemove(me, cur)) return fail('forbidden', 403);
    this.sql.exec(`DELETE FROM membership WHERE user_id = ?`, target);
    this.audit(actor, 'member.remove', target, { role: cur });
    return { removed: cur };
  }

  // ---- davet linkleri ----

  createInvite(actor: string, opts: { role: unknown; expiresInDays?: unknown; maxUses?: unknown }): Res<{ token: string; invite: InviteInfo }> {
    const me = this.role(actor);
    if (!canManage(me)) return fail('forbidden', 403);
    if (!isInviteRole(opts.role)) return fail(`role must be one of ${INVITE_ROLES.join(', ')}`, 400);
    const days = opts.expiresInDays === undefined ? DEFAULT_INVITE_DAYS : Number(opts.expiresInDays);
    if (!Number.isFinite(days) || days <= 0 || days > MAX_INVITE_DAYS) return fail(`expiresInDays must be 1..${MAX_INVITE_DAYS}`, 400);
    const max = opts.maxUses === undefined || opts.maxUses === null ? null : Number(opts.maxUses);
    if (max !== null && (!Number.isInteger(max) || max < 1 || max > MAX_INVITE_USES)) return fail(`maxUses must be 1..${MAX_INVITE_USES}`, 400);
    const pid = this.info()!.id;
    const token = `${pid}.${b64u(crypto.getRandomValues(new Uint8Array(32)))}`;
    const id = b64u(crypto.getRandomValues(new Uint8Array(9)));
    const t = this.now();
    const expires = t + Math.round(days * DAY);
    this.sql.exec(`INSERT INTO invite_link (token_hash, id, role, created_by, expires_at, max_uses, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, hashToken(token), id, opts.role, actor, expires, max, t);
    this.audit(actor, 'invite.create', id, { role: opts.role, expiresAt: expires, maxUses: max });
    return { token, invite: { id, role: opts.role, createdBy: actor, expiresAt: expires, maxUses: max, uses: 0, revokedAt: null, createdAt: t, state: 'active' } };
  }

  invites(actor: string): Res<InviteInfo[]> {
    if (!canManage(this.role(actor))) return fail('forbidden', 403);
    const t = this.now();
    return this.rows<InviteRow>(`SELECT * FROM invite_link ORDER BY created_at DESC`).map((l) => ({
      id: l.id, role: l.role, createdBy: l.created_by, expiresAt: l.expires_at, maxUses: l.max_uses, uses: l.uses, revokedAt: l.revoked_at, createdAt: l.created_at, state: inviteState(l, t),
    }));
  }

  revokeInvite(actor: string, id: string): Res<{ ok: true }> {
    if (!canManage(this.role(actor))) return fail('forbidden', 403);
    const l = this.rows<InviteRow>(`SELECT * FROM invite_link WHERE id = ?`, id)[0];
    if (!l) return fail('no such invite', 404);
    if (l.revoked_at === null) {
      this.sql.exec(`UPDATE invite_link SET revoked_at = ? WHERE id = ?`, this.now(), id);
      this.audit(actor, 'invite.revoke', id);
    }
    return { ok: true };
  }

  /**
   * Linki kabul eder: üyelik kurar, kullanım sayısını artırır. Hepsi eşzamanlı SQL (araya `await` girmez), bu yüzden
   * `max_uses` yarışta aşılamaz. Zaten üye olanın rolü değişmez ve kullanım harcanmaz.
   */
  accept(token: string, user: { id: string; name: string }): Res<{ projectId: string; role: ProjectRole; already: boolean }> {
    const info = this.info();
    if (!info || tokenProject(token) !== info.id) return fail('invalid invite', 404);
    const l = this.rows<InviteRow>(`SELECT * FROM invite_link WHERE token_hash = ?`, hashToken(token))[0];
    if (!l) return fail('invalid invite', 404);
    const state = inviteState(l, this.now());
    if (state !== 'active') return fail(`invite ${state}`, 410);
    const existing = this.role(user.id);
    if (existing) return { projectId: info.id, role: existing, already: true };
    const t = this.now();
    this.sql.exec(`UPDATE invite_link SET uses = uses + 1 WHERE token_hash = ?`, l.token_hash);
    this.sql.exec(`INSERT INTO membership (user_id, name, role, added_by, created_at) VALUES (?, ?, ?, ?, ?)`, user.id, user.name.slice(0, 80), l.role, l.created_by, t);
    // İlk üye girince ana dal korumalı olur (owner elle ayarlamadıysa); zorlama 8c'de.
    this.sql.exec(`UPDATE project SET protect_main = 1 WHERE protect_main_manual = 0`);
    this.touch();
    this.audit(user.id, 'invite.accept', l.id, { role: l.role });
    return { projectId: info.id, role: l.role, already: false };
  }

  // ---- panolar ----

  /** Yeni pano eklendiyse true (her WebSocket bağlantısında çağrılır; yinelenen kayıt güncelleme sayılmaz). */
  addBoard(id: string, parentId: string | null, title: string): boolean {
    const before = this.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM board`)[0].n;
    this.sql.exec(`INSERT OR IGNORE INTO board (id, parent_board_id, title, created_at) VALUES (?, ?, ?, ?)`, id, parentId, title.slice(0, MAX_NAME), this.now());
    const added = this.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM board`)[0].n > before;
    if (added) this.touch();
    return added;
  }
  /** Panoyu ve altındaki panoları proje listesinden çıkarır; çıkanların kimliklerini döner. */
  removeBoard(id: string): string[] {
    const all = this.boards();
    const gone = new Set([id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const b of all) if (b.parentId && gone.has(b.parentId) && !gone.has(b.id)) (gone.add(b.id), (grew = true));
    }
    const out = [...gone].filter((g) => all.some((b) => b.id === g));
    for (const g of out) this.sql.exec(`DELETE FROM board WHERE id = ?`, g);
    if (out.length) this.touch();
    return out;
  }
  boards(): BoardRow[] {
    return this.rows<{ id: string; parent_board_id: string | null; title: string }>(`SELECT id, parent_board_id, title FROM board`).map((b) => ({ id: b.id, parentId: b.parent_board_id, title: b.title }));
  }
  /** Proje sayfası için panolar (kök önce). */
  boardList(): { id: string; parentId: string | null; title: string; updatedAt: number }[] {
    return this.rows<{ id: string; parent_board_id: string | null; title: string; created_at: number }>(`SELECT * FROM board ORDER BY parent_board_id IS NOT NULL, created_at`).map((b) => ({ id: b.id, parentId: b.parent_board_id, title: b.title, updatedAt: b.created_at }));
  }

  // ---- özet ve katılma istekleri ----

  joinStatus(userId: string): JoinStatus {
    const r = this.rows<{ status: string; rejections: number }>(`SELECT status, rejections FROM join_request WHERE user_id = ?`, userId)[0];
    if (!r) return 'none';
    if (r.status === 'pending') return 'pending';
    if (r.rejections >= MAX_JOIN_REJECTIONS) return 'blocked';
    return r.status === 'rejected' ? 'rejected' : 'none';
  }

  /** Ortak proje nesnesi. `userId` null ise girişsiz. */
  summary(userId: string | null): ProjectSummary | null {
    const info = this.info();
    if (!info) return null;
    const owner = this.rows<{ name: string }>(`SELECT name FROM membership WHERE user_id = ?`, info.ownerId)[0]?.name ?? '';
    const myRole = userId ? this.role(userId) : null;
    return {
      id: info.id, name: info.name, description: info.description, visibility: info.visibility, owner: { id: info.ownerId, name: owner },
      boardCount: this.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM board`)[0].n, updatedAt: info.updatedAt, myRole,
      joinStatus: userId && !myRole ? this.joinStatus(userId) : null,
    };
  }

  /** Bekleyen isteği olanların sayısı (yalnız yönetenlere gösterilir). */
  pendingRequests(): number {
    return this.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM join_request WHERE status = 'pending'`)[0].n;
  }

  /** Açık projeye katılma isteği. Gizli projede ya da proje yoksa 404 (varlık sızdırılmaz). */
  requestJoin(user: { id: string; name: string }, noteIn: unknown): Res<{ status: 'pending' }> {
    if (this.info()?.visibility !== 'public') return fail('not found', 404);
    if (this.role(user.id)) return fail('already a member', 409, 'member');
    const note = typeof noteIn === 'string' ? noteIn.trim() : '';
    if (note.length > MAX_NOTE) return fail(`note must be at most ${MAX_NOTE} characters`, 400);
    const cur = this.rows<{ status: string; rejections: number }>(`SELECT status, rejections FROM join_request WHERE user_id = ?`, user.id)[0];
    if (cur?.status === 'pending') return fail('request already pending', 409, 'pending');
    if (cur && cur.rejections >= MAX_JOIN_REJECTIONS) return fail('no more requests allowed', 409, 'limit');
    const id = b64u(crypto.getRandomValues(new Uint8Array(9)));
    this.sql.exec(
      `INSERT INTO join_request (user_id, id, name, note, status, rejections, created_at) VALUES (?, ?, ?, ?, 'pending', 0, ?)
       ON CONFLICT(user_id) DO UPDATE SET id = excluded.id, name = excluded.name, note = excluded.note, status = 'pending', created_at = excluded.created_at`,
      user.id, id, user.name.slice(0, 80), note, this.now(),
    );
    this.audit(user.id, 'join.request', id);
    return { status: 'pending' };
  }

  /** Kişinin kendi bekleyen isteğini geri çekmesi. */
  withdrawJoin(userId: string): Res<{ ok: true }> {
    if (this.info()?.visibility !== 'public') return fail('not found', 404);
    const cur = this.rows<{ status: string }>(`SELECT status FROM join_request WHERE user_id = ?`, userId)[0];
    if (cur?.status !== 'pending') return fail('no pending request', 404);
    this.sql.exec(`UPDATE join_request SET status = 'idle' WHERE user_id = ?`, userId);
    this.audit(userId, 'join.withdraw');
    return { ok: true };
  }

  joinRequests(actor: string): Res<JoinRequestInfo[]> {
    if (this.info()?.visibility !== 'public') return fail('not found', 404);
    if (!canManage(this.role(actor))) return fail('forbidden', 403);
    return this.rows<{ id: string; user_id: string; name: string; note: string; created_at: number }>(`SELECT * FROM join_request WHERE status = 'pending' ORDER BY created_at`).map((r) => ({
      id: r.id, userId: r.user_id, name: r.name, note: r.note, createdAt: r.created_at,
    }));
  }

  approveJoin(actor: string, rid: string, role: unknown): Res<{ member: { userId: string; name: string; role: InviteRole } }> {
    if (this.info()?.visibility !== 'public') return fail('not found', 404);
    if (!canManage(this.role(actor))) return fail('forbidden', 403);
    if (!isInviteRole(role)) return fail(`role must be one of ${INVITE_ROLES.join(', ')}`, 400);
    const r = this.rows<{ user_id: string; name: string }>(`SELECT user_id, name FROM join_request WHERE id = ? AND status = 'pending'`, rid)[0];
    if (!r) return fail('no such request', 404);
    this.sql.exec(`DELETE FROM join_request WHERE user_id = ?`, r.user_id);
    this.sql.exec(`INSERT OR IGNORE INTO membership (user_id, name, role, added_by, created_at) VALUES (?, ?, ?, ?, ?)`, r.user_id, r.name, role, actor, this.now());
    this.sql.exec(`UPDATE project SET protect_main = 1 WHERE protect_main_manual = 0`);
    this.touch();
    this.audit(actor, 'join.approve', r.user_id, { role });
    return { member: { userId: r.user_id, name: r.name, role } };
  }

  rejectJoin(actor: string, rid: string): Res<{ userId: string }> {
    if (this.info()?.visibility !== 'public') return fail('not found', 404);
    if (!canManage(this.role(actor))) return fail('forbidden', 403);
    const r = this.rows<{ user_id: string }>(`SELECT user_id FROM join_request WHERE id = ? AND status = 'pending'`, rid)[0];
    if (!r) return fail('no such request', 404);
    this.sql.exec(`UPDATE join_request SET status = 'rejected', rejections = rejections + 1 WHERE user_id = ?`, r.user_id);
    this.audit(actor, 'join.reject', r.user_id);
    return { userId: r.user_id };
  }

  /** Dizin için özet satırı. */
  entry() {
    const s = this.summary(null);
    return s && { id: s.id, name: s.name, description: s.description, visibility: s.visibility, ownerId: s.owner.id, ownerName: s.owner.name, boardCount: s.boardCount, updatedAt: s.updatedAt };
  }
  memberIds(): string[] {
    return this.rows<{ user_id: string }>(`SELECT user_id FROM membership`).map((m) => m.user_id);
  }

  auditLog(limit = 100) {
    return this.rows<{ id: number; at: number; actor: string; action: string; target: string | null; detail: string | null }>(`SELECT * FROM audit ORDER BY id DESC LIMIT ?`, limit);
  }
}
