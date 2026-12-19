import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Doc } from '../shared/doc';
import type { Op } from '../shared/doc';
import { contentOf, diffContent, merge3, nextServerStamp, reconcile, unionUpdates } from '../shared/content';
import { hashObject, sha256 } from '../shared/sha256';
import { makeStamp } from '../shared/stamp';
import { validateTxn } from '../shared/validate';

const st = (n: number, node = 'a') => makeStamp(1_000_000 + n, 0, node);
const note = (id: string, text: string, n: number, node = 'a'): Op => ({ type: 'card.create', id, kind: 'note', fields: { pos: { x: 0, y: 0 }, size: { w: 200 }, text }, stamp: st(n, node) });
const build = (...ops: Op[]) => {
  const d = new Doc();
  for (const o of ops) d.apply(o);
  return d;
};
const apply = (d: Doc, ops: Op[]) => ops.forEach((o) => d.apply(o));

describe('sha256', () => {
  it('node crypto ile aynı', () => {
    for (const len of [0, 1, 55, 56, 63, 64, 65, 200, 1000]) {
      const b = new Uint8Array(len).map((_, i) => (i * 7 + len) & 255);
      expect(sha256(b)).toBe(createHash('sha256').update(b).digest('hex'));
    }
    expect(hashObject('blob', 'çö')).toBe(createHash('sha256').update(Buffer.concat([Buffer.from('blob 4\0'), Buffer.from('çö')])).digest('hex'));
  });
});

describe('reconcile', () => {
  it('eski içeriğe döndürür: değişen alan, silinen ve eklenen kart', () => {
    const d = build(note('n1', 'bir', 1), note('n2', 'iki', 2));
    const before = contentOf(d);
    apply(d, [{ type: 'card.set', id: 'n1', fields: { text: 'değişti' }, stamp: st(3) }, { type: 'card.delete', id: 'n2', stamp: st(4) }, note('n3', 'üç', 5)]);
    const ops = reconcile(d, before, nextServerStamp(d, 1_000_100));
    apply(d, ops);
    expect(diffContent(contentOf(d), before).entries).toEqual([]);
    expect(d.isCardLive('n2')).toBe(true);
    expect(d.isCardLive('n3')).toBe(false);
  });
  it('kaldırılan alanı da geri getirir, aynı içerikte op üretmez', () => {
    const d = build(note('n1', 'bir', 1));
    const before = contentOf(d);
    expect(reconcile(d, before, nextServerStamp(d, 2_000_000))).toEqual([]);
    d.apply({ type: 'card.set', id: 'n1', fields: { text: null }, stamp: st(2) });
    apply(d, reconcile(d, before, nextServerStamp(d, 2_000_000)));
    expect(contentOf(d).cards.n1.fields.text.v).toBe('bir');
  });
  it('Yjs listesini card.yreset ile sıfırlar', () => {
    const d = build(note('n1', 'x', 1));
    d.apply({ type: 'card.yupdate', id: 'n1', fields: { text: 'AAEC' }, stamp: st(2) });
    const withY = contentOf(d);
    d.apply({ type: 'card.yupdate', id: 'n1', fields: { text: 'BBBB' }, stamp: st(3) });
    expect(d.cards.get('n1')!.y!.text).toEqual(['AAEC', 'BBBB']);
    const ops = reconcile(d, withY, nextServerStamp(d, 2_000_000));
    expect(ops.map((o) => o.type)).toEqual(['card.yreset']);
    apply(d, ops);
    expect(d.cards.get('n1')!.y!.text).toEqual(['AAEC']);
  });
});

describe('Yjs op', () => {
  it('yupdate idempotent, ölü karta işlemez', () => {
    const d = build(note('n1', 'x', 1));
    const op: Op = { type: 'card.yupdate', id: 'n1', fields: { text: 'AAEC' }, stamp: st(2) };
    expect(d.apply(op)).toHaveLength(1);
    expect(d.apply(op)).toHaveLength(0);
    d.apply({ type: 'card.delete', id: 'n1', stamp: st(3) });
    expect(d.apply({ ...op, fields: { text: 'ZZZZ' } })).toHaveLength(0);
  });
  it('validate: istemci yreset gönderemez; yalnız not text alanı', () => {
    const d = build(note('n1', 'x', 1), { type: 'card.create', id: 'h1', kind: 'heading', fields: { pos: { x: 0, y: 0 }, size: { w: 100 }, text: 'a' }, stamp: st(1) });
    const ctx = { client: 'a', now: 1_000_100 };
    expect(validateTxn(d, [{ type: 'card.yupdate', id: 'n1', fields: { text: 'AAEC' }, stamp: st(2) }], ctx)).toBeNull();
    expect(validateTxn(d, [{ type: 'card.yreset', id: 'n1', fields: { text: [] }, stamp: st(2) }], ctx)).toMatch(/unknown op/);
    expect(validateTxn(d, [{ type: 'card.yupdate', id: 'n1', fields: { title: 'AAEC' }, stamp: st(2) }], ctx)).toMatch(/text/);
    expect(validateTxn(d, [{ type: 'card.yupdate', id: 'n1', fields: { text: '!!' }, stamp: st(2) }], ctx)).toMatch(/bad update/);
    expect(validateTxn(d, [{ type: 'card.yupdate', id: 'h1', fields: { text: 'AAEC' }, stamp: st(2) }], ctx)).toMatch(/note/);
  });
  it('unionUpdates sıra korur, tekrar eklemez', () => {
    expect(unionUpdates(['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c']);
  });
});

describe('merge3', () => {
  const base = build(note('n1', 'taban', 1), note('n2', 'iki', 1));
  const mk = (...ops: Op[]) => {
    const d = base.clone();
    apply(d, ops);
    return contentOf(d);
  };
  const b = contentOf(base);
  const set = (id: string, text: string, n: number): Op => ({ type: 'card.set', id, fields: { text }, stamp: st(n) });

  it('ayrı kartlar ve ayrı alanlar çakışmadan birleşir', () => {
    const ours = mk(set('n1', 'bizim', 2));
    const theirs = mk(set('n2', 'onların', 3), { type: 'card.set', id: 'n1', fields: { pos: { x: 5, y: 5 } }, stamp: st(3) });
    const r = merge3(b, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(r.content.cards.n1.fields.text.v).toBe('bizim');
    expect(r.content.cards.n1.fields.pos.v).toEqual({ x: 5, y: 5 });
    expect(r.content.cards.n2.fields.text.v).toBe('onların');
  });
  it('aynı alan farklı değişirse çakışma; strateji ve seçim çözer; hiçbiri uygulanmaz', () => {
    const ours = mk(set('n1', 'bizim', 2));
    const theirs = mk(set('n1', 'onların', 3));
    const r = merge3(b, ours, theirs);
    expect(r.conflicts).toMatchObject([{ kind: 'card', id: 'n1', field: 'text', ours: 'bizim', theirs: 'onların' }]);
    expect(merge3(b, ours, theirs, 'ours').content.cards.n1.fields.text.v).toBe('bizim');
    expect(merge3(b, ours, theirs, 'theirs').content.cards.n1.fields.text.v).toBe('onların');
    expect(merge3(b, ours, theirs, 'lww').content.cards.n1.fields.text.v).toBe('onların');
    expect(merge3(b, theirs, ours, 'lww').content.cards.n1.fields.text.v).toBe('onların');
    const picked = merge3(b, ours, theirs, undefined, [{ kind: 'card', id: 'n1', field: 'text', side: 'ours' }]);
    expect(picked.conflicts).toEqual([]);
    expect(picked.content.cards.n1.fields.text.v).toBe('bizim');
  });
  it('sil ya da değiştir: alan boş çakışma; lww damgaya bakar', () => {
    const ours = mk({ type: 'card.delete', id: 'n1', stamp: st(5) });
    const theirs = mk(set('n1', 'onların', 3));
    const r = merge3(b, ours, theirs);
    expect(r.conflicts).toMatchObject([{ id: 'n1', field: '' }]);
    expect('n1' in merge3(b, ours, theirs, 'lww').content.cards).toBe(false);
    const theirs2 = mk(set('n1', 'onların', 9));
    expect('n1' in merge3(b, ours, theirs2, 'lww').content.cards).toBe(true);
    expect('n1' in merge3(b, ours, theirs, undefined, [{ kind: 'card', id: 'n1', side: 'theirs' }]).content.cards).toBe(true);
  });
  it('Yjs listeleri birleşir, ayna alanlar çakışmaz', () => {
    const y1 = build(note('n1', 'a', 1));
    y1.apply({ type: 'card.yupdate', id: 'n1', fields: { text: 'AAAA' }, stamp: st(2) });
    const bb = contentOf(y1);
    const o = y1.clone();
    apply(o, [{ type: 'card.yupdate', id: 'n1', fields: { text: 'BBBB' }, stamp: st(3) }, { type: 'card.set', id: 'n1', fields: { 'd.text': 'ours-mirror' }, stamp: st(3) }]);
    const t = y1.clone();
    apply(t, [{ type: 'card.yupdate', id: 'n1', fields: { text: 'CCCC' }, stamp: st(4) }, { type: 'card.set', id: 'n1', fields: { 'd.text': 'theirs-mirror' }, stamp: st(4) }]);
    const r = merge3(bb, contentOf(o), contentOf(t));
    expect(r.conflicts).toEqual([]);
    expect(r.content.cards.n1.y!.text).toEqual(['AAAA', 'BBBB', 'CCCC']);
  });
});
