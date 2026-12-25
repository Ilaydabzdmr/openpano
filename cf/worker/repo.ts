// İçerik adreslemeli sürüm deposu (Go sunucusundaki vcs/objects + refs'in DO SQLite karşılığı).
//   blob   = tek kartın / kenarın içeriği (alanlar + damgalar + Yjs listesi), anahtarları sıralı JSON
//   tree   = { cards: {id: blobHash}, edges: {id: blobHash}, dead: {...} }
//   commit = { tree, parents, author, message, time, branch }
// Hash = SHA-256("<tür> <bayt>\0<veri>"). Aynı içerik tek satır tutulur (dedup); satır sınırı 2 MB olduğu için
// büyük nesneler parçalara bölünür. Referanslar (refs) yalnız karşılaştır-ve-değiştir (CAS) ile ilerler.

import { canon, emptyContent, type CardC, type Content, type EdgeC } from '../shared/content';
import { hashObject } from '../shared/sha256';

const CHUNK = 500_000;

// `files` (proje dosyaları: yol -> fblob hash'i) yalnız kök panoda ve boş değilse yazılır; böylece dosyasız eski
// commit'lerin tree hash'i değişmez.
export type Tree = { cards: Record<string, string>; edges: Record<string, string>; dead: Content['dead']; files?: Record<string, string> };
export type CommitObj = { tree: string; parents: string[]; author: string; message: string; time: number; branch: string };

export class Repo {
  constructor(private sql: SqlStorage) {}

  init() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS objects (hash TEXT NOT NULL, n INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (hash, n)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS refs (name TEXT PRIMARY KEY, hash TEXT NOT NULL) WITHOUT ROWID;
    `);
  }

  has(hash: string): boolean {
    return this.sql.exec(`SELECT 1 FROM objects WHERE hash = ? AND n = 0`, hash).toArray().length > 0;
  }

  /** Nesneyi yazar (varsa dokunmaz) ve hash'ini döndürür. `known`: hash'i önceden hesaplanmışsa tekrar hesaplanmaz. */
  put(kind: string, data: string, known?: string): string {
    const hash = known ?? hashObject(kind, data);
    if (this.has(hash)) return hash;
    for (let i = 0, n = 0; i < Math.max(data.length, 1); i += CHUNK, n++) {
      this.sql.exec(`INSERT OR IGNORE INTO objects (hash, n, kind, data) VALUES (?, ?, ?, ?)`, hash, n, kind, data.slice(i, i + CHUNK));
    }
    return hash;
  }

  get(hash: string): { kind: string; data: string } | null {
    const rows = this.sql.exec<{ kind: string; data: string }>(`SELECT kind, data FROM objects WHERE hash = ? ORDER BY n`, hash).toArray();
    return rows.length ? { kind: rows[0].kind, data: rows.map((r) => r.data).join('') } : null;
  }

  // ---- ref (CAS) ----

  ref(name: string): string | null {
    return this.sql.exec<{ hash: string }>(`SELECT hash FROM refs WHERE name = ?`, name).toArray()[0]?.hash ?? null;
  }

  /** `expect` şimdiki değerle aynıysa ilerletir; değilse false ("ref_moved"). */
  cas(name: string, expect: string | null, next: string): boolean {
    if (this.ref(name) !== expect) return false;
    this.sql.exec(`INSERT OR REPLACE INTO refs (name, hash) VALUES (?, ?)`, name, next);
    return true;
  }

  dropRef(name: string) {
    this.sql.exec(`DELETE FROM refs WHERE name = ?`, name);
  }

  // ---- içerik <-> nesneler ----

  commit(hash: string): CommitObj | null {
    const o = this.get(hash);
    return o && o.kind === 'commit' ? (JSON.parse(o.data) as CommitObj) : null;
  }

  tree(hash: string): Tree | null {
    const o = this.get(hash);
    return o && o.kind === 'tree' ? (JSON.parse(o.data) as Tree) : null;
  }

  /** İçeriği ağaç olarak yazar; önceki ağaçla aynı kalan blob'lara hiç dokunmaz (satır yazımı bütçesi). */
  putContent(c: Content, prev: Tree | null, files: Record<string, string> = {}): string {
    const tree: Tree = { cards: {}, edges: {}, dead: c.dead };
    if (Object.keys(files).length) tree.files = files;
    const blob = (id: string, v: CardC | EdgeC, old: Record<string, string> | undefined, into: Record<string, string>) => {
      const data = canon(v);
      const hash = hashObject('blob', data);
      into[id] = hash;
      if (old?.[id] !== hash) this.put('blob', data, hash);
    };
    for (const [id, v] of Object.entries(c.cards)) blob(id, v, prev?.cards, tree.cards);
    for (const [id, v] of Object.entries(c.edges)) blob(id, v, prev?.edges, tree.edges);
    return this.put('tree', canon(tree));
  }

  /** Commit ağacının dosya haritası (yol -> hash); yoksa boş. */
  treeFiles(treeHash: string): Record<string, string> {
    return this.tree(treeHash)?.files ?? {};
  }

  content(treeHash: string): Content {
    const t = this.tree(treeHash);
    if (!t) return emptyContent();
    const c: Content = { cards: {}, edges: {}, dead: t.dead };
    for (const [id, h] of Object.entries(t.cards)) c.cards[id] = JSON.parse(this.get(h)!.data) as CardC;
    for (const [id, h] of Object.entries(t.edges)) c.edges[id] = JSON.parse(this.get(h)!.data) as EdgeC;
    return c;
  }

  putCommit(o: CommitObj): string {
    return this.put('commit', canon(o));
  }

  /** `from`'dan geriye tüm atalar (kendisi dahil). Sınır: dev geçmişte DO'yu uyutmamak için. */
  ancestors(from: string, cap = 5000): Set<string> {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length && seen.size < cap) {
      const h = stack.pop()!;
      if (seen.has(h)) continue;
      seen.add(h);
      for (const p of this.commit(h)?.parents ?? []) stack.push(p);
    }
    return seen;
  }

  /** İlk ebeveynleri izleyerek en eski atayı (kök commit) bulur. */
  rootOf(from: string, cap = 5000): string | null {
    let h = from;
    for (let i = 0; i < cap; i++) {
      const c = this.commit(h);
      if (!c) return null;
      if (!c.parents.length) return h;
      h = c.parents[0];
    }
    return null;
  }

  /** En yeni ortak ata: ortak atalar içinde, başka bir ortak atanın atası olmayan. Yoksa null. */
  mergeBase(a: string, b: string): string | null {
    const bAnc = this.ancestors(b);
    const common = [...this.ancestors(a)].filter((h) => bAnc.has(h));
    if (!common.length) return null;
    // c, ortak bir d'nin atasıysa aradaki her şey de ortaktır; bu yüzden "doğrudan ortak çocuğu var mı" bakmak yeter.
    const hasCommonChild = new Set<string>();
    for (const h of common) for (const p of this.commit(h)?.parents ?? []) hasCommonChild.add(p);
    return common.find((h) => !hasCommonChild.has(h)) ?? null;
  }

  /**
   * Birleştirme tabanı. Dal, ana dalın o anki KAYITLI ucundan çıkar ama içeriği canlı hâlinden alır; kayıtsız
   * değişiklik varsa ortak ata (ana dalın eski ucu) dalın gerçek çıkış içeriğinden geridir ve sahte çakışma çıkarır.
   * Dalın kök commit'i ortak atanın çocuğuysa gerçek taban odur. Ortak ata dalın kendi commit'iyse (dal daha önce
   * birleşti, üstünde çalışma sürdü) taban ortak atadır: sonraki commit kök değil, yeni iştir.
   */
  forkBase(main: string, head: string): string | null {
    const mb = this.mergeBase(main, head);
    if (!mb || mb === head) return mb;
    // Dalın ilk commit'i: ilk ebeveynleri izleyip ebeveyni ortak ata olanı bul.
    for (let h = head, i = 0; i < 5000; i++) {
      const c = this.commit(h);
      if (!c || !c.parents.length) break;
      if (c.parents[0] === mb) return this.commit(mb)?.branch === c.branch ? mb : h;
      h = c.parents[0];
    }
    return mb;
  }

  /** Zamana göre yeniden eskiye. */
  log(head: string, limit: number): { hash: string; c: CommitObj }[] {
    const out: { hash: string; c: CommitObj }[] = [];
    const seen = new Set<string>();
    const frontier = [head];
    while (frontier.length && out.length < limit) {
      frontier.sort((x, y) => (this.commit(y)?.time ?? 0) - (this.commit(x)?.time ?? 0));
      const h = frontier.shift()!;
      if (seen.has(h)) continue;
      seen.add(h);
      const c = this.commit(h);
      if (!c) continue;
      out.push({ hash: h, c });
      frontier.push(...c.parents);
    }
    return out;
  }
}
