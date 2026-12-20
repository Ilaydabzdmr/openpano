// Proje dosyaları (yalnız metin/kod, satır içi). Kök panonun Durable Object'inde yaşar: commit, revert ve dal
// işlemleri pano satırlarıyla AYNI transaction'da dosya ağacına da dokunsun diye (docs/dosyalar.md).
// Cloudflare'e bağımlı değil (yalnız `exec` bekler), vitest'te node:sqlite ile denenir.
//
//   files(br, path, hash)   dalın çalışma ağacı (kaydedilmemiş hâl)
//   fmeta(hash, size)       her gövdenin bayt boyutu (kota ve listeler için)
//   objects                 gövde: kind 'fblob', data = metin; hash = SHA-256("fblob <bayt>\0<metin>")
//
// Aynı metin = aynı hash = tek nesne (dedup). Commit'in tree'sine `files: {yol: hash}` girer; commit tree
// hash'i dosyaları da kapsar, bu yüzden tek CAS pano + dosyaları birlikte ilerletir.

import { checkUpload, MAX_FILES, PROJECT_QUOTA, pathError } from '../shared/filetypes';
import { hashObject } from '../shared/sha256';
import type { Repo } from './repo';

export type Sql = { exec(query: string, ...bindings: any[]): { toArray(): any[]; one(): any } };
export type FileErr = { error: string; status: number; code: string };
export type Putted = { path: string; hash: string; size: number; deduped: boolean; changed: boolean };
export const isFileErr = (r: unknown): r is FileErr => typeof r === 'object' && r !== null && 'status' in r && 'code' in r;
const fail = (status: number, code: string, error: string): FileErr => ({ status, code, error });

export type Change = { path: string; status: 'new' | 'modified' | 'deleted' };

export class FileStore {
  constructor(
    private sql: Sql,
    private repo: Repo,
  ) {}

  init() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS files (br TEXT NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (br, path)) WITHOUT ROWID`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS fmeta (hash TEXT PRIMARY KEY, size INTEGER NOT NULL) WITHOUT ROWID`);
  }

  private rows<T>(q: string, ...b: unknown[]): T[] {
    return this.sql.exec(q, ...b).toArray() as T[];
  }

  /** Dalın çalışma ağacı: yol -> hash. */
  list(br: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const r of this.rows<{ path: string; hash: string }>(`SELECT path, hash FROM files WHERE br = ? ORDER BY path`, br)) out[r.path] = r.hash;
    return out;
  }

  size(hash: string): number {
    return this.rows<{ size: number }>(`SELECT size FROM fmeta WHERE hash = ?`, hash)[0]?.size ?? 0;
  }

  sizes(hashes: string[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const h of hashes) out[h] = this.size(h);
    return out;
  }

  /** Projedeki tüm gövdelerin toplam baytı (tekilleştirilmiş; geçmiş sürümler dahil, silme yer açmaz). */
  usage(): number {
    return this.rows<{ n: number | null }>(`SELECT SUM(size) AS n FROM fmeta`)[0]?.n ?? 0;
  }

  /** Metin gövdesi ya da null (yoksa ya da dosya gövdesi değilse). */
  body(hash: string): string | null {
    const o = this.repo.get(hash);
    return o && o.kind === 'fblob' ? o.data : null;
  }

  /** Dosyayı dalın çalışma ağacına yazar. Denetimler: yol, tür/magic, boyut, kota, dosya sayısı, dosya/klasör çakışması. */
  put(br: string, path: string, bytes: Uint8Array, quota = PROJECT_QUOTA): Putted | FileErr {
    const pe = pathError(path);
    if (pe) return fail(400, 'bad_path', pe);
    const c = checkUpload(path, bytes);
    if (!c.ok) return c;
    if (c.kind === 'binary') return fail(503, 'binary_disabled', 'binary files are disabled on this deployment');
    const cur = this.list(br);
    // Bir yol hem dosya hem klasör olamaz.
    for (const p of Object.keys(cur)) {
      if (p !== path && (p.startsWith(`${path}/`) || path.startsWith(`${p}/`))) return fail(409, 'path_conflict', `conflicts with "${p}"`);
    }
    if (!(path in cur) && Object.keys(cur).length >= MAX_FILES) return fail(409, 'too_many_files', `a version holds at most ${MAX_FILES} files`);
    const hash = hashObject('fblob', c.text);
    const deduped = this.repo.has(hash);
    if (!deduped) {
      if (this.usage() + bytes.length > quota) return fail(413, 'quota', 'project file quota is full');
      this.repo.put('fblob', c.text, hash);
      this.sql.exec(`INSERT OR IGNORE INTO fmeta (hash, size) VALUES (?, ?)`, hash, bytes.length);
    }
    const changed = cur[path] !== hash;
    this.sql.exec(`INSERT OR REPLACE INTO files (br, path, hash) VALUES (?, ?, ?)`, br, path, hash);
    return { path, hash, size: bytes.length, deduped, changed };
  }

  remove(br: string, path: string): boolean {
    const had = path in this.list(br);
    this.sql.exec(`DELETE FROM files WHERE br = ? AND path = ?`, br, path);
    return had;
  }

  /** Dalın çalışma ağacını verilen haritayla değiştirir (revert, dal kurma, birleştirme). */
  replace(br: string, map: Record<string, string>) {
    this.sql.exec(`DELETE FROM files WHERE br = ?`, br);
    for (const [path, hash] of Object.entries(map)) this.sql.exec(`INSERT INTO files (br, path, hash) VALUES (?, ?, ?)`, br, path, hash);
  }

  dropBranch(br: string) {
    this.sql.exec(`DELETE FROM files WHERE br = ?`, br);
  }
}

/** `from` ağacından `to` ağacına dosya değişiklikleri (ada göre sıralı). */
export const changes = (from: Record<string, string>, to: Record<string, string>): Change[] => {
  const out: Change[] = [];
  for (const [p, h] of Object.entries(to)) {
    if (!(p in from)) out.push({ path: p, status: 'new' });
    else if (from[p] !== h) out.push({ path: p, status: 'modified' });
  }
  for (const p of Object.keys(from)) if (!(p in to)) out.push({ path: p, status: 'deleted' });
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
};

/**
 * Üç yönlü dosya birleştirme: bir taraf tabana eşitse öbürünü al; ikisi de değiştiyse `picks[yol]` varsa o taraf,
 * yoksa `theirs` stratejisinde öbürü, aksi hâlde bizim taraf. `conflicts`: iki tarafın da değiştirdiği tüm yollar;
 * `unresolved`: bunlardan `picks` ile açıkça seçilmemiş olanlar (öneri birleştirmede sessiz seçim yapılmaz).
 */
export const mergeFiles = (base: Record<string, string>, ours: Record<string, string>, theirs: Record<string, string>, takeTheirs: boolean, picks: Record<string, 'ours' | 'theirs'> = {}) => {
  const out: Record<string, string> = {};
  const conflicts: string[] = [];
  const unresolved: string[] = [];
  for (const p of new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])) {
    const b = base[p];
    const o = ours[p];
    const t = theirs[p];
    let pick: string | undefined;
    if (o === t) pick = o;
    else if (o === b) pick = t;
    else if (t === b) pick = o;
    else {
      conflicts.push(p);
      const side = Object.hasOwn(picks, p) ? picks[p] : null;
      if (!side) unresolved.push(p);
      pick = (side ?? (takeTheirs ? 'theirs' : 'ours')) === 'theirs' ? t : o;
    }
    if (pick !== undefined) out[p] = pick;
  }
  return { files: out, conflicts, unresolved };
};
