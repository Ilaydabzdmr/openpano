import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { checkUpload, kindByPath, pathError, sniff } from '../shared/filetypes';
import { emptyContent } from '../shared/content';
import { changes, FileStore, isFileErr, mergeFiles } from '../worker/files';
import { Repo } from '../worker/repo';

const shim = (db: DatabaseSync) => ({
  exec(q: string, ...b: unknown[]) {
    const rows = /^\s*(CREATE|PRAGMA)/i.test(q) && b.length === 0 ? (db.exec(q), []) : (db.prepare(q).all(...(b as never[])) as unknown[]);
    return { toArray: () => rows, one: () => rows[0] };
  },
});
const enc = (s: string) => new TextEncoder().encode(s);
const setup = () => {
  const sql = shim(new DatabaseSync(':memory:'));
  const repo = new Repo(sql as never);
  repo.init();
  const files = new FileStore(sql as never, repo);
  files.init();
  return { repo, files };
};
const put = (f: FileStore, br: string, p: string, s: string, quota?: number) => {
  const r = f.put(br, p, enc(s), quota);
  if (isFileErr(r)) throw new Error(`${r.status} ${r.code}`);
  return r;
};

describe('dosya türleri', () => {
  it('uzantı + magic', () => {
    expect(kindByPath('a/b.ts')).toBe('text');
    expect(kindByPath('x.png')).toBe('binary');
    expect(kindByPath('x.exe')).toBeNull();
    expect(sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('png');
  });
  it('yol denetimi', () => {
    for (const p of ['', '/a', 'a/../b', 'a//b', '../x', 'a\\b']) expect(pathError(p)).not.toBeNull();
    expect(pathError('src/a.ts')).toBeNull();
  });
  it('tür uyuşmazlığı, boyut, ikili', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(checkUpload('a.txt', png)).toMatchObject({ ok: false, status: 415 });
    expect(checkUpload('a.txt', new Uint8Array(1024 * 1024 + 1).fill(97))).toMatchObject({ ok: false, status: 413 });
    expect(checkUpload('a.txt', new Uint8Array([97, 0, 98]))).toMatchObject({ ok: false });
    expect(checkUpload('a.bin', enc('x'))).toMatchObject({ ok: false, status: 415 });
  });
});

describe('FileStore', () => {
  it('dedup: aynı metin iki yolda tek nesne', () => {
    const { files, repo } = setup();
    const a = put(files, 'main', 'a.txt', 'merhaba');
    const b = put(files, 'main', 'b/c.txt', 'merhaba');
    expect(a.hash).toBe(b.hash);
    expect(b.deduped).toBe(true);
    expect(files.usage()).toBe(7);
    expect(repo.has(a.hash)).toBe(true);
  });
  it('reddedilenler: ikili 503, kota 413, çakışma 409', () => {
    const { files } = setup();
    expect(files.put('main', 'a.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toMatchObject({ status: 503, code: 'binary_disabled' });
    put(files, 'main', 'a.txt', 'x'.repeat(10), 15);
    expect(files.put('main', 'b.txt', enc('y'.repeat(10)), 15)).toMatchObject({ status: 413, code: 'quota' });
    expect(files.put('main', 'a.txt/b.txt', enc('z'))).toMatchObject({ status: 409, code: 'path_conflict' });
    expect(files.put('main', '../x.txt', enc('z'))).toMatchObject({ status: 400 });
  });
  it('tek commit ağacı dosyaları da kapsar; geri yükleme ikisini birlikte döndürür', () => {
    const { files, repo } = setup();
    put(files, 'main', 'a.txt', 'bir');
    const t1 = repo.putContent(emptyContent(), null, files.list('main'));
    put(files, 'main', 'a.txt', 'iki');
    put(files, 'main', 'n.txt', 'yeni');
    const t2 = repo.putContent(emptyContent(), null, files.list('main'));
    expect(t1).not.toBe(t2);
    expect(Object.keys(repo.treeFiles(t2))).toEqual(['a.txt', 'n.txt']);
    files.replace('main', repo.treeFiles(t1));
    expect(Object.keys(files.list('main'))).toEqual(['a.txt']);
    expect(files.body(files.list('main')['a.txt']!)).toBe('bir');
  });
  it('dosyasız ağacın hash değeri değişmez', () => {
    const { repo } = setup();
    expect(repo.putContent(emptyContent(), null)).toBe(repo.putContent(emptyContent(), null, {}));
    expect(repo.treeFiles(repo.putContent(emptyContent(), null))).toEqual({});
  });
});

describe('değişiklik ve birleştirme', () => {
  it('changes', () => {
    expect(changes({ a: '1', b: '2' }, { a: '1', b: '3', c: '4' })).toEqual([
      { path: 'b', status: 'modified' },
      { path: 'c', status: 'new' },
    ]);
    expect(changes({ a: '1' }, {})).toEqual([{ path: 'a', status: 'deleted' }]);
  });
  it('mergeFiles: tek taraf değişir, ikisi değişirse çakışma', () => {
    const r = mergeFiles({ a: '1', b: '1' }, { a: '2', b: '1' }, { a: '1', b: '3', c: '9' }, false);
    expect(r.files).toEqual({ a: '2', b: '3', c: '9' });
    expect(r.conflicts).toEqual([]);
    const k = mergeFiles({ a: '1' }, { a: '2' }, { a: '3' }, false);
    expect(k.conflicts).toEqual(['a']);
    expect(k.files.a).toBe('2');
    expect(mergeFiles({ a: '1' }, { a: '2' }, { a: '3' }, true).files.a).toBe('3');
  });
});
