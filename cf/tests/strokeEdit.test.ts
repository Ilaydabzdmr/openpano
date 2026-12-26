import { describe, expect, it } from 'vitest';

import { colorRuns } from '../web/src/board/pen';
import { applyChange, blendAlong, densify, eraseAlong } from '../web/src/board/strokeEdit';

const line = (y = 0, color = '#FF0000', over: object = {}) => ({ color, size: 4, points: [0, y, 100, y], ...over });
const at = (x: number, y: number) => ({ x0: x, y0: y, x1: x, y1: y });

describe('eraseAlong', () => {
  it('iki noktalı uzun çizgiyi ortadan böler, uçlar silgi sınırında kalır', () => {
    const out = eraseAlong([line()], at(50, 0), 10);
    expect(out).toHaveLength(2);
    expect(out[0].points[0]).toBe(0);
    expect(out[0].points.at(-2)).toBeCloseTo(38, 0);
    expect(out[1].points[0]).toBeCloseTo(62, 0);
    expect(out[1].points.at(-2)).toBe(100);
    expect(out[0].color).toBe('#FF0000');
  });
  it('uçtan siler, tamamını kaplayınca kaldırır, hızlı çekişte arayı atlamaz', () => {
    expect(eraseAlong([line()], at(0, 0), 10)).toHaveLength(1);
    expect(eraseAlong([line()], { x0: 0, y0: 0, x1: 100, y1: 0 }, 10)).toEqual([]);
    expect(eraseAlong([line()], { x0: 50, y0: -200, x1: 50, y1: 200 }, 10)).toHaveLength(2);
    expect(eraseAlong([line(0, '#FF0000', { points: [5, 5] })], at(5, 5), 10)).toEqual([]);
  });
  it('değmediği çizgilerin ve listenin kimliğini korur', () => {
    const list = [line(), line(300)];
    expect(eraseAlong(list, at(50, 100), 10)).toBe(list);
    expect(eraseAlong(list, at(50, 0), 10)[2]).toBe(list[1]);
  });
  it('karışmış renkler parçalarla birlikte bölünür', () => {
    const mixed = blendAlong([line(0), line(6, '#0000FF')], at(50, 3), 18);
    for (const s of eraseAlong(mixed, at(50, 3), 5)) expect(s.colors).toHaveLength(s.points.length / 2);
  });
});

describe('blendAlong', () => {
  const near = (s: { points: number[]; colors?: string[] }, x: number) => {
    let best = 0;
    for (let i = 0; i < s.points.length; i += 2) if (Math.abs(s.points[i] - x) < Math.abs(s.points[best] - x)) best = i;
    return s.colors![best / 2];
  };
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

  it('fırçanın altında renkler yaklaşır, dışı aynı kalır', () => {
    let l = [line(0), line(6, '#0000FF')];
    for (let i = 0; i < 20; i += 1) l = blendAlong(l, at(50, 3), 18);
    const [a, b] = [rgb(near(l[0], 50)), rgb(near(l[1], 50))];
    a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThan(25));
    expect(near(l[0], 0)).toBe('#FF0000');
    expect(near(l[1], 100)).toBe('#0000FF');
  });
  it('uç uca iki renk arasında sıçramasız geçiş olur', () => {
    let l = [line(0, '#FF0000', { points: [0, 0, 50, 0] }), line(0, '#0000FF', { points: [50, 0, 100, 0] })];
    for (let i = 0; i < 6; i += 1) l = blendAlong(l, { x0: 35, y0: 0, x1: 65, y1: 0 }, 18);
    const all = l.flatMap((s) => s.colors!).map(rgb);
    const jump = Math.max(...all.slice(1).map((c, i) => Math.max(...c.map((v, k) => Math.abs(v - all[i][k])))));
    expect(jump).toBeLessThan(80);
  });
  it('tek renkte hiçbir şeyi değiştirmez', () => {
    const list = [line(0), line(6)];
    expect(blendAlong(list, at(50, 3), 18)).toBe(list);
  });
});

it('densify sık çizgide aynısını döner, sıklaştırınca bir daha değişmez', () => {
  const d = densify(line(0, '#FF0000', { points: [0, 0, 40, 30, 90, 0, 120, 50] }), 3);
  expect(densify(d, 3)).toBe(d);
  expect(d.points.slice(-2)).toEqual([120, 50]);
});

it('colorRuns aynı renkli komşuları birleştirir', () => {
  expect(colorRuns([0, 0, 1, 0, 2, 0, 3, 0], ['#A', '#A', '#A', '#B'])).toHaveLength(2);
});

it('applyChange: geri alma başkasının çizgisini korur ve yerine koyar', () => {
  const [a, b, other] = [line(0), line(50), line(90, '#00FF00')];
  const cut = eraseAlong([a, b], at(50, 0), 10);
  expect(applyChange(structuredClone(cut), cut, [a, b])).toEqual([a, b]);
  expect(applyChange([...cut, other], cut, [a, b])).toEqual([a, b, other]);
  expect(applyChange([a, other], [a], [a, b])).toEqual([a, other, b]);
});
