import { describe, expect, it } from 'vitest';

import { validInk } from '../shared/ink';

const s = (over: object = {}) => ({ color: '#4C7CF5', size: 3, points: [0, 0, 10, 10], ...over });

describe('validInk', () => {
  it('geçerli çizgiyi ve boş listeyi kabul eder', () => {
    expect(validInk('board', [s()])).toEqual([s()]);
    expect(validInk('board', [])).toEqual([]);
  });
  it('fazla alanları atar', () => {
    expect(validInk('board', [{ ...s(), evil: 1 }])).toEqual([s()]);
  });
  it('bozuk yer, renk, boyut ve noktaları reddeder', () => {
    expect(validInk('', [s()])).toBeNull();
    expect(validInk('x'.repeat(65), [s()])).toBeNull();
    expect(validInk('board', [s({ color: 'red' })])).toBeNull();
    expect(validInk('board', [s({ color: '#fff;background:url(x)' })])).toBeNull();
    expect(validInk('board', [s({ size: 0 })])).toBeNull();
    expect(validInk('board', [s({ size: 65 })])).toBeNull();
    expect(validInk('board', [s({ points: [1, 2, 3] })])).toBeNull();
    expect(validInk('board', [s({ points: [1, Number.NaN] })])).toBeNull();
    expect(validInk('board', [s({ points: [1, '2'] })])).toBeNull();
    expect(validInk('board', 'x')).toBeNull();
  });
  it('nokta renklerini doğrular', () => {
    const c = s({ colors: ['#FF0000', '#00FF00'] });
    expect(validInk('board', [c])).toEqual([c]);
    expect(validInk('board', [s({ colors: ['#FF0000'] })])).toBeNull();
    expect(validInk('board', [s({ colors: ['#FF0000', 'url(x)'] })])).toBeNull();
  });
  it('dolgu halkalarını doğrular', () => {
    const f = s({ points: [0, 0, 9, 0, 9, 9], fill: [3] });
    expect(validInk('board', [f])).toEqual([f]);
    for (const fill of [[], [2], [4], [1.5, 1.5], ['3'], 3]) expect(validInk('board', [{ ...f, fill }])).toBeNull();
  });
  it('sınırları uygular', () => {
    expect(validInk('board', Array.from({ length: 2001 }, () => s()))).toBeNull();
    expect(validInk('board', [s({ points: new Array(40002).fill(1) })])).toBeNull();
    expect(validInk('board', [s({ points: new Array(40000).fill(1) })])).not.toBeNull();
  });
});
