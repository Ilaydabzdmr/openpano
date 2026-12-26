import { describe, expect, it } from 'vitest';

import { applyChange, blendAlong, eraseAlong, fillAt } from '../web/src/board/strokeEdit';
import { fillRings } from '../web/src/board/strokeFill';
import type { Stroke } from '../web/src/board/types';

const pen = (points: number[], size = 3): Stroke => ({ color: '#000000', size, points });
const box = (x0: number, y0: number, x1: number, y1: number) => [pen([x0, y0, x1, y0]), pen([x1, y0, x1, y1]), pen([x1, y1, x0, y1]), pen([x0, y1, x0, y0])];
const area = (s: Stroke) =>
  fillRings(s).reduce((sum, r, k) => {
    const a = Math.abs(r.reduce((t, p, i) => t + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0)) / 2;
    return k ? sum - a : a;
  }, 0);
const fills = (l: Stroke[] | null) => (l ?? []).filter((s) => s.fill);

describe('fillAt', () => {
  it('kapalı kutuyu çizginin altına kadar doldurur, dolgu çizgilerin altına girer', () => {
    const out = fillAt(box(0, 0, 100, 80), 50, 40, '#FF0000', 1)!;
    expect(out).toHaveLength(5);
    expect(out[0].fill).toBeDefined();
    expect(area(out[0])).toBeGreaterThan(97 * 77);
    expect(area(out[0])).toBeLessThan(102 * 82);
    expect(out[0].points.length).toBeLessThan(40);
  });
  it('dışarı ya da açık şekle tıklayınca null döner', () => {
    expect(fillAt([], 0, 0, '#FF0000', 1)).toBeNull();
    expect(fillAt(box(0, 0, 100, 80), 150, 40, '#FF0000', 1)).toBeNull();
    expect(fillAt(box(0, 0, 100, 80).slice(1), 50, 40, '#FF0000', 1)).toBeNull();
  });
  it('küçük açıklığı kapalı sayar, köşeleri de doldurur', () => {
    const open = [...box(0, 0, 100, 80).slice(1), pen([0, 0, 45, 0]), pen([57, 0, 100, 0])];
    const [f] = fills(fillAt(open, 50, 40, '#FF0000', 1));
    expect(area(f)).toBeGreaterThan(97 * 77);
    expect(area(f)).toBeLessThan(103 * 86);
  });
  it('içteki şekli boş bırakır, yakınlaştırma sonucu değiştirmez', () => {
    for (const zoom of [0.5, 1, 3]) {
      const [f] = fills(fillAt([...box(0, 0, 100, 100), ...box(40, 40, 60, 60)], 20, 20, '#FF0000', zoom));
      expect(f.fill).toHaveLength(2);
      expect(Math.abs(area(f) - 9600)).toBeLessThan(500);
    }
  });
  it('yeniden boyamak eskisinin yerini alır; bölünen alanın yalnız yarısı değişir', () => {
    const one = fillAt(box(0, 0, 100, 80), 50, 40, '#FF0000', 1)!;
    const two = fillAt(one, 50, 40, '#00FF00', 1)!;
    expect(fills(two).map((s) => s.color)).toEqual(['#00FF00']);
    const half = fills(fillAt([...two, pen([50, 0, 50, 80])], 25, 40, '#0000FF', 1));
    expect(half.map((s) => s.color)).toEqual(['#00FF00', '#0000FF']);
    for (const f of half) expect(Math.abs(area(f) - 4000)).toBeLessThan(400);
  });
});

describe('dolgu ve öbür araçlar', () => {
  const filled = fillAt(box(0, 0, 100, 80), 50, 40, '#FF0000', 1)!;
  it('silgi dolguyu ikiye böler, dokunmadığını aynen bırakır', () => {
    const cut = fills(eraseAlong(filled, { x0: 50, y0: -20, x1: 50, y1: 100 }, 10));
    expect(cut).toHaveLength(2);
    expect(area(cut[0]) + area(cut[1])).toBeLessThan(area(filled[0]) * 0.82);
    expect(eraseAlong(filled, { x0: 300, y0: 0, x1: 310, y1: 0 }, 10)).toBe(filled);
  });
  it('silgi ortada delik açar', () => {
    const [f] = fills(eraseAlong(filled, { x0: 50, y0: 40, x1: 50, y1: 40 }, 10));
    expect(f.fill).toHaveLength(2);
  });
  it('Blend dolguyu bozmaz', () => {
    expect(blendAlong(filled, { x0: 50, y0: 40, x1: 55, y1: 40 }, 18)).toBe(filled);
  });
  it('başkası çizerken eklenen dolgu yine alta girer', () => {
    const base = box(0, 0, 100, 80);
    const other = pen([5, 5, 9, 9]);
    const out = applyChange([...base, other], base, filled);
    expect(out[0].fill).toBeDefined();
    expect(out).toHaveLength(6);
  });
});
