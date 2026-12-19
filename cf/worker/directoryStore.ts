// Proje dizini: ana sayfadaki "Projelerim" ve "Keşfet" listelerinin tek kaynağı. Tek örnek ("index") bir Durable Object'te
// durur (docs/m8-tasarim.md §1.1). Gerçek kaynak ProjectDO'dur; o her değişimde buraya özet yazar. Cloudflare'e bağımlı DEĞİL
// (yalnız `exec`), bu yüzden vitest'te node:sqlite ile denenir.
// Gizlilik kuralı: gizli projeler de burada durur (Projelerim için); Keşfet sorgusu `visibility = 'public'` ile SÜZER, tek yer orası.

import type { Sql } from './projectStore';

export type Visibility = 'private' | 'public';
export type Entry = { id: string; name: string; description: string; visibility: Visibility; ownerId: string; ownerName: string; boardCount: number; updatedAt: number };
export type Listed = Entry & { myRole: string | null; joinStatus: 'none' | 'pending' | null };
export type Sort = 'updated' | 'boards' | 'name';

export const EXPLORE_DEFAULT_LIMIT = 20;
export const EXPLORE_MAX_LIMIT = 50;

/** Aramada büyük/küçük harf ve Türkçe harf farkını yok sayar (hem kayıt hem sorgu bundan geçer). */
export const fold = (s: string) =>
  s
    .replace(/İ/g, 'i').replace(/I/g, 'i')
    .toLowerCase()
    .replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u');

type Row = { project_id: string; name: string; description: string; visibility: Visibility; owner_id: string; owner_name: string; board_count: number; updated_at: number; my_role?: string | null; pending?: number | null };

export class DirectoryStore {
  constructor(private sql: Sql) {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS entry (
        project_id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', visibility TEXT NOT NULL,
        owner_id TEXT NOT NULL, owner_name TEXT NOT NULL, board_count INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, search TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS entry_owner ON entry (owner_id);
      CREATE TABLE IF NOT EXISTS member_ref (user_id TEXT NOT NULL, project_id TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (user_id, project_id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS request_ref (user_id TEXT NOT NULL, project_id TEXT NOT NULL, PRIMARY KEY (user_id, project_id)) WITHOUT ROWID;
    `);
  }

  private rows<T>(q: string, ...b: unknown[]): T[] {
    return this.sql.exec(q, ...b).toArray() as T[];
  }

  upsert(e: Entry): void {
    this.sql.exec(
      `INSERT INTO entry (project_id, name, description, visibility, owner_id, owner_name, board_count, updated_at, search) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET name = excluded.name, description = excluded.description, visibility = excluded.visibility, owner_id = excluded.owner_id,
         owner_name = excluded.owner_name, board_count = excluded.board_count, updated_at = excluded.updated_at, search = excluded.search`,
      e.id, e.name, e.description, e.visibility, e.ownerId, e.ownerName, e.boardCount, e.updatedAt, fold(`${e.name} ${e.description}`),
    );
  }

  remove(projectId: string): void {
    this.sql.exec(`DELETE FROM entry WHERE project_id = ?`, projectId);
    this.sql.exec(`DELETE FROM member_ref WHERE project_id = ?`, projectId);
    this.sql.exec(`DELETE FROM request_ref WHERE project_id = ?`, projectId);
  }

  setRole(userId: string, projectId: string, role: string | null): void {
    if (role) this.sql.exec(`INSERT INTO member_ref (user_id, project_id, role) VALUES (?, ?, ?) ON CONFLICT(user_id, project_id) DO UPDATE SET role = excluded.role`, userId, projectId, role);
    else this.sql.exec(`DELETE FROM member_ref WHERE user_id = ? AND project_id = ?`, userId, projectId);
  }

  setPending(userId: string, projectId: string, pending: boolean): void {
    if (pending) this.sql.exec(`INSERT OR IGNORE INTO request_ref (user_id, project_id) VALUES (?, ?)`, userId, projectId);
    else this.sql.exec(`DELETE FROM request_ref WHERE user_id = ? AND project_id = ?`, userId, projectId);
  }

  /** Aynı sahibin aynı adlı (büyük/küçük harf farkı yok) başka projesi var mı. */
  nameTaken(ownerId: string, name: string): boolean {
    return this.rows<{ name: string }>(`SELECT name FROM entry WHERE owner_id = ?`, ownerId).some((r) => fold(r.name) === fold(name));
  }

  private toListed(r: Row, userId: string | null): Listed {
    return {
      id: r.project_id, name: r.name, description: r.description, visibility: r.visibility, ownerId: r.owner_id, ownerName: r.owner_name,
      boardCount: r.board_count, updatedAt: r.updated_at, myRole: r.my_role ?? null, joinStatus: userId ? (r.pending ? 'pending' : 'none') : null,
    };
  }

  /** Kullanıcının projeleri (üye ya da sahip), güncelleme azalan. */
  mine(userId: string, filter?: 'owner' | 'member'): Listed[] {
    const where = filter === 'owner' ? `AND m.role = 'owner'` : filter === 'member' ? `AND m.role <> 'owner'` : '';
    return this.rows<Row>(
      `SELECT e.*, m.role AS my_role FROM member_ref m JOIN entry e ON e.project_id = m.project_id WHERE m.user_id = ? ${where} ORDER BY e.updated_at DESC, e.project_id`,
      userId,
    ).map((r) => this.toListed(r, userId));
  }

  /**
   * Keşfet: YALNIZ açık projeler. Girişliyse üyesi olduğu projeler çıkmaz. Sayfalama: `cursor` sıra numarasıdır (opak dize).
   */
  explore(opts: { userId: string | null; q?: string; sort?: Sort; cursor?: string; limit?: number }): { projects: Listed[]; nextCursor: string | null } {
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? EXPLORE_DEFAULT_LIMIT) || EXPLORE_DEFAULT_LIMIT, 1), EXPLORE_MAX_LIMIT);
    const offset = Math.max(Number.parseInt(opts.cursor ?? '0', 10) || 0, 0);
    const order = opts.sort === 'boards' ? `e.board_count DESC, e.updated_at DESC` : opts.sort === 'name' ? `e.name COLLATE NOCASE ASC` : `e.updated_at DESC`;
    const where = [`e.visibility = 'public'`];
    const args: unknown[] = [];
    if (opts.userId) {
      where.push(`NOT EXISTS (SELECT 1 FROM member_ref m WHERE m.user_id = ? AND m.project_id = e.project_id)`);
      args.push(opts.userId);
    }
    const q = fold(opts.q?.trim() ?? '');
    if (q) {
      where.push(`e.search LIKE ? ESCAPE '\\'`);
      args.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    const pendingCol = opts.userId ? `(SELECT 1 FROM request_ref r WHERE r.user_id = ? AND r.project_id = e.project_id) AS pending` : `NULL AS pending`;
    const sel = opts.userId ? [opts.userId, ...args] : args;
    const rows = this.rows<Row>(
      `SELECT e.*, NULL AS my_role, ${pendingCol} FROM entry e WHERE ${where.join(' AND ')} ORDER BY ${order}, e.project_id LIMIT ? OFFSET ?`,
      ...sel, limit + 1, offset,
    );
    const more = rows.length > limit;
    return { projects: rows.slice(0, limit).map((r) => this.toListed(r, opts.userId)), nextCursor: more ? String(offset + limit) : null };
  }
}
