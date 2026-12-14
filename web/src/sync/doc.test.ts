import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyOp, compareStamp, emptyState, viewOf } from './doc';
import type { Op } from './types';

type Vector = {
  name: string;
  setup: Op[];
  concurrent: Op[];
  expect: ReturnType<typeof viewOf>;
};

const vectors: Vector[] = JSON.parse(readFileSync(new URL('../../../protocol/testdata/merge-vectors.json', import.meta.url), 'utf8')).cases;

const permutations = <T>(xs: T[]): T[][] =>
  xs.length === 0 ? [[]] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

describe('shared merge vectors (same file the Go server runs)', () => {
  for (const v of vectors) {
    it(v.name, () => {
      for (const order of permutations(v.concurrent)) {
        const st = emptyState();
        for (const op of v.setup) applyOp(st, op);
        for (const op of order) applyOp(st, op);
        expect(viewOf(st)).toEqual(v.expect);
      }
    });
  }
});

describe('stamps', () => {
  it('orders by wall, counter, client', () => {
    expect(compareStamp({ w: 1, c: 0, n: 'a' }, { w: 2, c: 0, n: 'a' })).toBeLessThan(0);
    expect(compareStamp({ w: 2, c: 1, n: 'a' }, { w: 2, c: 0, n: 'z' })).toBeGreaterThan(0);
    expect(compareStamp({ w: 2, c: 1, n: 'a' }, { w: 2, c: 1, n: 'b' })).toBeLessThan(0);
    expect(compareStamp({ w: 2, c: 1, n: 'a' }, { w: 2, c: 1, n: 'a' })).toBe(0);
  });
});
