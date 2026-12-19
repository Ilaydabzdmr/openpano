import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { DirectoryStore, fold, type Entry } from '../worker/directoryStore';
import { isFail, MAX_JOIN_REJECTIONS, ProjectStore, type Sql } from '../worker/projectStore';

const shim = (db: DatabaseSync): Sql => ({
  exec(q, ...b) {
    const rows = /^\s*(CREATE|PRAGMA)/i.test(q) && b.length === 0 ? (db.exec(q), []) : (db.prepare(q).all(...b) as unknown[]);
    return { toArray: () => rows, one: () => rows[0] };
  },
});
const ok = <T>(r: T | { error: string; status: number }): T => {
  if (isFail(r)) throw new Error(`beklenmeyen hata: ${r.error} ${r.status}`);
  return r;
};
const code = (r: unknown) => (isFail(r) ? `${r.status}${r.code ? ':' + r.code : ''}` : 'ok');

const entry = (id: string, over: Partial<Entry> = {}): Entry => ({ id, name: id, description: '', visibility: 'public', ownerId: 'o', ownerName: 'Olcay', boardCount: 1, updatedAt: 1000, ...over });

describe('dizin: keşfet ve projelerim', () => {
  const setup = () => new DirectoryStore(shim(new DatabaseSync(':memory:')));

  it('gizli proje keşfette ve aramada çıkmaz, sahibinin Projelerim listesinde çıkar', () => {
    const d = setup();
    d.upsert(entry('acik', { name: 'Açık Pano' }));
    d.upsert(entry('gizli', { name: 'Gizli Pano', visibility: 'private' }));
    d.setRole('o', 'acik', 'owner');
    d.setRole('o', 'gizli', 'owner');
    expect(d.explore({ userId: null }).projects.map((p) => p.id)).toEqual(['acik']);
    expect(d.explore({ userId: 'x', q: 'gizli' }).projects).toEqual([]);
    expect(d.mine('o').map((p) => p.id).sort()).toEqual(['acik', 'gizli']);
    expect(d.mine('o', 'member')).toEqual([]);
    expect(d.mine('x')).toEqual([]);
  });

  it('girişli kullanıcının üyesi olduğu proje keşfette çıkmaz; bekleyen istek etiketi gelir', () => {
    const d = setup();
    d.upsert(entry('a'));
    d.upsert(entry('b'));
    d.setRole('u', 'a', 'viewer');
    d.setPending('u', 'b', true);
    const r = d.explore({ userId: 'u' }).projects;
    expect(r.map((p) => p.id)).toEqual(['b']);
    expect(r[0].joinStatus).toBe('pending');
    expect(d.explore({ userId: null }).projects.map((p) => p.joinStatus)).toEqual([null, null]);
  });

  it('arama Türkçe harf ve büyük/küçük farkını yok sayar; % ve _ düz karakterdir', () => {
    const d = setup();
    d.upsert(entry('1', { name: 'Şeker Dükkanı', description: 'tatlı' }));
    d.upsert(entry('2', { name: '100%_ok' }));
    expect(fold('İSTANBUL ığ')).toBe('istanbul ig');
    expect(d.explore({ userId: null, q: 'SEKER dukkani' }).projects.map((p) => p.id)).toEqual(['1']);
    expect(d.explore({ userId: null, q: 'tatli' }).projects.map((p) => p.id)).toEqual(['1']);
    expect(d.explore({ userId: null, q: '%' }).projects.map((p) => p.id)).toEqual(['2']);
    expect(d.explore({ userId: null, q: 'yok böyle' }).projects).toEqual([]);
  });

  it('üç sıralama ve sayfalama', () => {
    const d = setup();
    for (let i = 0; i < 5; i++) d.upsert(entry(`p${i}`, { name: `Ad ${String.fromCharCode(69 - i)}`, boardCount: i, updatedAt: 1000 + i }));
    expect(d.explore({ userId: null }).projects.map((p) => p.id)).toEqual(['p4', 'p3', 'p2', 'p1', 'p0']);
    expect(d.explore({ userId: null, sort: 'boards' }).projects[0].id).toBe('p4');
    expect(d.explore({ userId: null, sort: 'name' }).projects.map((p) => p.name)).toEqual(['Ad A', 'Ad B', 'Ad C', 'Ad D', 'Ad E']);
    const first = d.explore({ userId: null, limit: 2 });
    expect(first.projects.map((p) => p.id)).toEqual(['p4', 'p3']);
    const next = d.explore({ userId: null, limit: 2, cursor: first.nextCursor! });
    expect(next.projects.map((p) => p.id)).toEqual(['p2', 'p1']);
    expect(d.explore({ userId: null, limit: 2, cursor: next.nextCursor! }).nextCursor).toBeNull();
    expect(d.explore({ userId: null, limit: 999 }).projects).toHaveLength(5);
  });

  it('proje silinince her listeden gider; aynı sahip aynı adı iki kez kullanamaz', () => {
    const d = setup();
    d.upsert(entry('a', { name: 'Fikir' }));
    d.setRole('o', 'a', 'owner');
    expect(d.nameTaken('o', 'fikir')).toBe(true);
    expect(d.nameTaken('baska', 'fikir')).toBe(false);
    d.remove('a');
    expect(d.explore({ userId: null }).projects).toEqual([]);
    expect(d.mine('o')).toEqual([]);
  });
});

describe('katılma istekleri', () => {
  const setup = (visibility: 'public' | 'private' = 'public') => {
    const store = new ProjectStore(shim(new DatabaseSync(':memory:')));
    store.create({ id: 'p1', name: 'Proje', ownerId: 'own', ownerName: 'Olcay', visibility, description: 'açıklama' });
    return store;
  };
  const ali = { id: 'ali', name: 'Ali' };

  it('yeni proje görünürlük ve açıklamayla kurulur; özet sahibi ve rolü verir', () => {
    const s = setup();
    expect(s.summary('own')).toMatchObject({ visibility: 'public', description: 'açıklama', owner: { id: 'own', name: 'Olcay' }, myRole: 'owner', joinStatus: null });
    expect(s.summary('ali')).toMatchObject({ myRole: null, joinStatus: 'none' });
    expect(s.summary(null)).toMatchObject({ myRole: null, joinStatus: null });
  });

  it('istek, mükerrer 409, geri çekme, yeniden istek', () => {
    const s = setup();
    ok(s.requestJoin(ali, 'merhaba'));
    expect(s.joinStatus('ali')).toBe('pending');
    expect(code(s.requestJoin(ali, ''))).toBe('409:pending');
    expect(code(s.requestJoin({ id: 'own', name: 'x' }, ''))).toBe('409:member');
    expect(code(s.requestJoin({ id: 'z', name: 'Z' }, 'x'.repeat(201)))).toBe('400');
    ok(s.withdrawJoin('ali'));
    expect(s.joinStatus('ali')).toBe('none');
    expect(code(s.withdrawJoin('ali'))).toBe('404');
    ok(s.requestJoin(ali, ''));
    expect(s.pendingRequests()).toBe(1);
  });

  it('owner onaylar: seçilen rolle üye olur; yalnız yönetenler görür ve karar verir', () => {
    const s = setup();
    ok(s.requestJoin(ali, 'not'));
    const [req] = ok(s.joinRequests('own'));
    expect(req).toMatchObject({ userId: 'ali', name: 'Ali', note: 'not' });
    expect(code(s.joinRequests('ali'))).toBe('403');
    expect(code(s.approveJoin('ali', req.id, 'editor'))).toBe('403');
    expect(code(s.approveJoin('own', req.id, 'owner'))).toBe('400');
    expect(code(s.approveJoin('own', req.id, 'maintainer'))).toBe('400');
    expect(ok(s.approveJoin('own', req.id, 'commenter')).member).toEqual({ userId: 'ali', name: 'Ali', role: 'commenter' });
    expect(s.role('ali')).toBe('commenter');
    expect(code(s.approveJoin('own', req.id, 'viewer'))).toBe('404');
    expect(s.pendingRequests()).toBe(0);
  });

  it('ret: üye olmaz; en çok 3 ret sonrası yeniden istek 409 limit', () => {
    const s = setup();
    for (let i = 1; i <= MAX_JOIN_REJECTIONS; i++) {
      ok(s.requestJoin(ali, ''));
      const [req] = ok(s.joinRequests('own'));
      ok(s.rejectJoin('own', req.id));
      expect(s.role('ali')).toBeNull();
      expect(s.joinStatus('ali')).toBe(i < MAX_JOIN_REJECTIONS ? 'rejected' : 'blocked');
    }
    expect(code(s.requestJoin(ali, ''))).toBe('409:limit');
  });

  it('gizli projede istek uçları 404', () => {
    const s = setup('private');
    expect(code(s.requestJoin(ali, ''))).toBe('404');
    expect(code(s.joinRequests('own'))).toBe('404');
    expect(code(s.approveJoin('own', 'x', 'viewer'))).toBe('404');
    expect(s.access(null)).toMatchObject({ ready: true, role: null, visibility: 'private' });
  });

  it('görünürlük sonradan değişmez', () => {
    const s = setup('private');
    expect(code(s.update('own', { visibility: 'public' }))).toBe('400');
    expect(code(s.update('own', { visibility: 'private', name: 'Yeni ad' }))).toBe('ok');
  });
});
