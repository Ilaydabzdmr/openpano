import { describe, expect, it } from 'vitest';

import { Doc, visibleFields, type Op } from '../shared/doc';
import { Clock, cmp, makeStamp, parseStamp } from '../shared/stamp';
import { validateTxn } from '../shared/validate';

const ctx = { client: 'a', now: Date.now() };
const at = (n: number, node = 'a') => makeStamp(1000 + n, 0, node);
const create = (id: string, stamp: string, fields = {}): Op => ({ type: 'card.create', id, kind: 'note', fields: { pos: { x: 0, y: 0 }, ...fields }, stamp });

describe('stamp', () => {
  it('sirali ve cozumlenebilir', () => {
    expect(cmp(at(1), at(2))).toBe(-1);
    expect(parseStamp(makeStamp(5, 3, 'n'))).toEqual({ wall: 5, counter: 3, node: 'n' });
  });
  it('saat geri gitse de artar', () => {
    let t = 100;
    const c = new Clock('n', () => t);
    const a = c.tick();
    t = 50;
    expect(cmp(c.tick(), a)).toBe(1);
  });
});

describe('Doc LWW', () => {
  it('ayni alanda yeni damga kazanir, sira onemsiz', () => {
    const ops: Op[] = [create('k', at(1)), { type: 'card.set', id: 'k', fields: { 'd.text': 'eski' }, stamp: at(2) }, { type: 'card.set', id: 'k', fields: { 'd.text': 'yeni' }, stamp: at(3, 'b') }];
    const a = new Doc();
    ops.forEach((o) => a.apply(o));
    const b = new Doc();
    [ops[0], ops[2], ops[1]].forEach((o) => b.apply(o));
    expect(visibleFields(a.cards.get('k')!)['d.text']).toBe('yeni');
    expect(a.toJSON()).toEqual(b.toJSON());
  });
  it('farkli alanlar birlesir', () => {
    const d = new Doc();
    [create('k', at(1)), { type: 'card.set', id: 'k', fields: { pos: { x: 5, y: 5 } }, stamp: at(2) } as Op, { type: 'card.set', id: 'k', fields: { 'd.text': 'x' }, stamp: at(2, 'b') } as Op].forEach((o) => d.apply(o));
    const f = visibleFields(d.cards.get('k')!);
    expect(f.pos).toEqual({ x: 5, y: 5 });
    expect(f['d.text']).toBe('x');
  });
  it('silme mezar tasi birakir, eski yazi geri getirmez, yeni create diriltir', () => {
    const d = new Doc();
    d.apply(create('k', at(1)));
    d.apply({ type: 'card.delete', id: 'k', stamp: at(5) });
    expect(d.isCardLive('k')).toBe(false);
    d.apply({ type: 'card.set', id: 'k', fields: { 'd.text': 'gec geldi' }, stamp: at(3) });
    expect(d.isCardLive('k')).toBe(false);
    d.apply(create('k', at(9)));
    expect(d.isCardLive('k')).toBe(true);
    expect(visibleFields(d.cards.get('k')!)['d.text']).toBeUndefined();
  });
  it('baglanti iki ucu da canliyken gorunur', () => {
    const d = new Doc();
    [create('a', at(1)), create('b', at(1)), { type: 'edge.create', id: 'e', from: 'a', to: 'b', fields: {}, stamp: at(2) } as Op].forEach((o) => d.apply(o));
    expect(d.liveEdges()).toHaveLength(1);
    d.apply({ type: 'card.delete', id: 'b', stamp: at(3) });
    expect(d.liveEdges()).toHaveLength(0);
  });
  it('JSON gidis donus', () => {
    const d = new Doc();
    d.apply(create('k', at(1), { 'd.text': 'a' }));
    expect(Doc.fromJSON(d.toJSON()).toJSON()).toEqual(d.toJSON());
  });
});

describe('validateTxn', () => {
  it('gecerli yazi gecer', () => {
    expect(validateTxn(new Doc(), [create('k', at(1))], ctx)).toBeNull();
  });
  it('olmayan karti degistirmeyi reddeder', () => {
    expect(validateTxn(new Doc(), [{ type: 'card.set', id: 'x', fields: { 'd.text': 'a' }, stamp: at(1) }], ctx)).toMatch(/missing/);
  });
  it('bilinmeyen alan ve tehlikeli adresi reddeder', () => {
    const d = new Doc();
    expect(validateTxn(d, [create('k', at(1), { zzz: 1 })], ctx)).not.toBeNull();
    expect(validateTxn(d, [{ type: 'card.create', id: 'l', kind: 'link', fields: { pos: { x: 0, y: 0 }, 'd.url': 'javascript:alert(1)' }, stamp: at(1) }], ctx)).not.toBeNull();
  });
  it('dizi olmayan govdeyi reddeder', () => {
    expect(validateTxn(new Doc(), 'x', ctx)).not.toBeNull();
  });
});
