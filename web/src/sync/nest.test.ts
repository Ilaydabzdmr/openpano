import { describe, expect, it } from 'vitest';
import vectors from '../../../protocol/testdata/frac-vectors.json';
import { keyBetween, validKey } from './frac';
import { cellText, childrenOf, parentOf, tableAxis } from './nest';
import type { View } from './doc';

describe('fractional index', () => {
  it('matches the Go vectors', () => {
    for (const v of vectors) expect(keyBetween(v.a, v.b), `${v.a}|${v.b}`).toBe(v.key);
  });
  it('always lands strictly between, in any order of insertion', () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const keys: string[] = [];
    for (let i = 0; i < 500; i++) {
      const at = rnd(keys.length + 1);
      const a = at > 0 ? keys[at - 1] : '';
      const b = at < keys.length ? keys[at] : '';
      const k = keyBetween(a, b);
      expect(validKey(k)).toBe(true);
      if (a) expect(k > a).toBe(true);
      if (b) expect(k < b).toBe(true);
      keys.splice(at, 0, k);
    }
    expect([...keys].sort()).toEqual(keys);
  });
  it('refuses bad input', () => {
    expect(() => keyBetween('b', 'a')).toThrow();
    expect(() => keyBetween('a0', '')).toThrow();
  });
});

describe('nesting and tables', () => {
  const cards: View['cards'] = {
    col: { kind: 'column', fields: {} },
    a: { kind: 'note', fields: { parent: 'col', order: 'k' } },
    b: { kind: 'note', fields: { parent: 'col', order: 'V' } },
    c: { kind: 'note', fields: { parent: 'col', order: 'V' } }, // same key as b: tie by id
    gone: { kind: 'note', fields: { parent: 'deleted-col', order: 'V' } }, // its column is not in the view
    free: { kind: 'note', fields: {} },
    tb: { kind: 'table', fields: { 'row.r2': 'k', 'row.r1': 'V', 'row.r3': '', 'col.c1': 'V', 'cell.r1.c1': 'hi' } },
  };
  it('orders children by key then id and drops orphans', () => {
    expect(childrenOf(cards, 'col')).toEqual(['b', 'c', 'a']);
    expect(parentOf(cards, 'gone')).toBe('');
    expect(parentOf(cards, 'free')).toBe('');
  });
  it('reads table axes and cells', () => {
    expect(tableAxis(cards.tb.fields, 'row')).toEqual(['r1', 'r2']);
    expect(tableAxis(cards.tb.fields, 'col')).toEqual(['c1']);
    expect(cellText(cards.tb.fields, 'r1', 'c1')).toBe('hi');
    expect(cellText(cards.tb.fields, 'r2', 'c1')).toBe('');
  });
});
