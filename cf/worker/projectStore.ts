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

export type Fail = { error: string; status: number };
export type Res<T> = T | Fail;
export const isFail = (r: unknown): r is Fail => typeof r === 'object' && r !== null && 'error' in r && 'status' in r;
const fail = (error: string, status: number): Fail => ({ error, status });

export const DAY = 24 * 3600 * 1000;
export const DEFAULT_INVITE_DAYS = 7;
export const MAX_INVITE_DAYS = 30;
export const MAX_INVITE_USES = 1000;
const MAX_NAME = 200;

export type ProjectInfo = {
  id: string;
  name: string;
  slug: string;
  visibility: 'private' | 'public';
  defaultBranch: string;
  ownerId: string;
  /** Ana dal koruması: şimdilik yalnız alan; zorlama 8c'de. */
  protectMain: boolean;
  /** Editor kendi önerisini birleştirebilir mi (8c'de kullanılır). */
  editorSelfMerge: boolean;
  createdAt: number;
};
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
  create(p: { id: string; name: string; ownerId: string; ownerName: string; migratedFrom?: string }): void {
    if (this.ready()) return;
    const t = this.now();
    const name = p.name.trim().slice(0, MAX_NAME) || 'Adsız proje';
    this.sql.exec(`INSERT INTO project (id, name, slug, owner_id, migrated_from, created_at) VALUES (?, ?, ?, ?, ?, ?)`, p.id, name, slugify(name), p.ownerId, p.migratedFrom ?? null, t);
    this.sql.exec(`INSERT INTO membership (user_id, name, role, added_by, created_at) VALUES (?, ?, 'owner', NULL, ?)`, p.ownerId, p.ownerName.slice(0, 80), t);
    this.audit(p.ownerId, p.migratedFrom ? 'project.migrate' : 'project.create', p.id);
  }

  info(): ProjectInfo | null {
    const r = this.rows<{ id: string; name: string; slug: string; visibility: 'private' | 'public'; default_branch: string; owner_id: string; protect_main: number; editor_self_merge: number; created_at: number }>(`SELECT * FROM project`)[0];
    return r && { id: r.id, name: r.name, slug: r.slug, visibility: r.visibility, defaultBranch: r.default_branch, ownerId: r.owner_id, protectMain: !!r.protect_main, editorSelfMerge: !!r.editor_self_merge, createdAt: r.created_at };
  }

  migratedFrom(): string | null {
    return this.rows<{ migrated_from: string | null }>(`SELECT migrated_from FROM project`)[0]?.migrated_from ?? null;
  }

  role(userId: string): ProjectRole | null {
    const r = this.rows<{ role: string }>(`SELECT role FROM membership WHERE user_id = ?`, userId)[0]?.role;
    return isRole(r) ? r : null;
  }

  /** Ayarlar (yalnız owner): ad, ana dal koruması, editor kendi önerisini birleştirir mi. Görünürlük 8d'ye kadar private. */
  update(actor: string, patch: { name?: unknown; protectMain?: unknown; editorSelfMerge?: unknown; visibility?: unknown }): Res<ProjectInfo> {
    if (this.role(actor) !== 'owner') return fail('only the owner can change settings', 403);
    if (patch.visibility !== undefined && patch.visibility !== 'private') return fail('public projects are not available yet', 400);
    if (typeof patch.name === 'string') {
      const name = patch.name.trim().slice(0, MAX_NAME);
      if (!name) return fail('bad name', 400);
      this.sql.exec(`UPDATE project SET name = ?, slug = ?`, name, slugify(name));
    }
    if (typeof patch.protectMain === 'boolean') this.sql.exec(`UPDATE project SET protect_main = ?, protect_main_manual = 1`, patch.protectMain ? 1 : 0);
    if (typeof patch.editorSelfMerge === 'boolean') this.sql.exec(`UPDATE project SET editor_self_merge = ?`, patch.editorSelfMerge ? 1 : 0);
    this.audit(actor, 'project.update', null, patch);
    return this.info()!;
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
    this.audit(user.id, 'invite.accept', l.id, { role: l.role });
    return { projectId: info.id, role: l.role, already: false };
  }

  // ---- panolar ----

  addBoard(id: string, parentId: string | null, title: string) {
    this.sql.exec(`INSERT OR IGNORE INTO board (id, parent_board_id, title, created_at) VALUES (?, ?, ?, ?)`, id, parentId, title.slice(0, MAX_NAME), this.now());
  }
  boards(): BoardRow[] {
    return this.rows<{ id: string; parent_board_id: string | null; title: string }>(`SELECT id, parent_board_id, title FROM board`).map((b) => ({ id: b.id, parentId: b.parent_board_id, title: b.title }));
  }

  auditLog(limit = 100) {
    return this.rows<{ id: number; at: number; actor: string; action: string; target: string | null; detail: string | null }>(`SELECT * FROM audit ORDER BY id DESC LIMIT ?`, limit);
  }
}
