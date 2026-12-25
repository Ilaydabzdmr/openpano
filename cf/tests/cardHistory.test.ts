import { describe, expect, it } from 'vitest';

import { classify, MERGE_MS, summarize, type HistoryRow } from '../shared/cardHistory';

const s = 'x';
const row = (user: string, at: number, ops: unknown[], client = 'c1'): HistoryRow => ({ client, user, at, ops: JSON.stringify(ops) });
const create = (id: string) => ({ type: 'card.create', id, kind: 'note', fields: {}, stamp: s });
const set = (id: string, fields: Record<string, unknown>) => ({ type: 'card.set', id, fields, stamp: s });

describe('classify', () => {
  it('yerlesim, tepki, yorum ve icerik ayrilir', () => {
    expect(classify(set('a', { pos: { x: 1, y: 1 } }) as never)).toBe('moved');
    expect(classify(set('a', { pos: {}, size: {}, 'd.z': 2 }) as never)).toBe('moved');
    expect(classify(set('a', { 'd.reactions': [] }) as never)).toBe('reacted');
    expect(classify(set('a', { 'd.comments': [] }) as never)).toBe('commented');
    expect(classify(set('a', { pos: {}, 'd.text': 'x' }) as never)).toBe('edited');
    expect(classify({ type: 'card.yupdate', id: 'a', fields: { 'd.doc': 'u' }, stamp: s } as never)).toBe('edited');
    expect(classify(set('a', {}) as never)).toBeNull();
  });
});

describe('summarize', () => {
  it('ekleyen, son duzenleyen ve son tasiyan; baska kartlarin opu sayilmaz', () => {
    const rows = [
      row('ayse', 1000, [create('a'), create('b')]),
      row('ali', 2000, [set('a', { 'd.text': 'merhaba' })]),
      row('ayse', 3000, [set('a', { pos: { x: 5, y: 5 } })]),
      row('veli', 4000, [set('b', { 'd.text': 'baska' })]),
    ];
    const h = summarize(rows, 'a');
    expect(h.created).toMatchObject({ user: 'ayse', at: 1000, kind: 'created' });
    expect(h.edited).toMatchObject({ user: 'ali', at: 2000 });
    expect(h.moved).toMatchObject({ user: 'ayse', at: 3000 });
    expect(h.total).toBe(3);
    expect(h.people).toBe(2);
    expect(h.events.map((e) => e.kind)).toEqual(['moved', 'edited', 'created']);
  });

  it('ayni kisinin art arda yazilari birlesir, ara uzarsa ayrilir', () => {
    const rows = [row('ali', 0, [create('a')]), ...[1, 2, 3].map((i) => row('ali', i * 1000, [set('a', { 'd.text': String(i) })])), row('ali', 3000 + MERGE_MS + 1, [set('a', { 'd.text': 'son' })])];
    const h = summarize(rows, 'a');
    expect(h.events.map((e) => [e.kind, e.count])).toEqual([
      ['edited', 1],
      ['edited', 3],
      ['created', 1],
    ]);
    expect(h.edited?.at).toBe(3000 + MERGE_MS + 1);
  });

  it('silinip geri gelen kart: ikinci olusturma restored olur; sunucu satiri ad tasir', () => {
    const rows = [row('ali', 1, [create('a')]), row('ali', 2, [{ type: 'card.delete', id: 'a', stamp: s }]), row('Ayse', 3, [create('a')], 'srv')];
    const h = summarize(rows, 'a');
    expect(h.created?.user).toBe('ali');
    expect(h.events[0]).toMatchObject({ kind: 'restored', srv: true, user: 'Ayse' });
    expect(h.edited?.kind).toBe('restored');
  });

  it('bozuk satir atlanir', () => {
    expect(summarize([{ client: 'c', user: 'u', at: 1, ops: '{bozuk' }], 'a').total).toBe(0);
  });
});
