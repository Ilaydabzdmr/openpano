import { describe, expect, it } from 'vitest';
import { bounds, compactPoints, MAX_COORDS, strokeField, strokePath, strokesAt, strokesOf } from './strokes';

describe('strokes', () => {
  it('reads live strokes and skips deleted and unset ones', () => {
    const f = {
      pos: { x: 1, y: 1 },
      [strokeField('b')]: { c: '#000', w: 3, p: [0, 0, 5, 5] },
      [strokeField('a')]: { c: '#f00', w: 2, p: [1, 1] },
      [strokeField('gone')]: '',
      [strokeField('unset')]: null,
      [strokeField('junk')]: { c: 1 },
    };
    expect(strokesOf(f).map((s) => s.id)).toEqual(['a', 'b']);
  });
  it('two clients\' strokes sit side by side, the order does not depend on arrival', () => {
    const one = strokesOf({ [strokeField('x1')]: { c: '#000', w: 1, p: [0, 0] }, [strokeField('y1')]: { c: '#000', w: 1, p: [1, 1] } });
    const two = strokesOf({ [strokeField('y1')]: { c: '#000', w: 1, p: [1, 1] }, [strokeField('x1')]: { c: '#000', w: 1, p: [0, 0] } });
    expect(one).toEqual(two);
  });
  it('compacts: rounds, drops near duplicates, stays under the server limit', () => {
    expect(compactPoints([0.04, 0.06, 0.2, 0.2, 5.123, 5.987])).toEqual([0, 0.1, 5.1, 6]);
    const long: number[] = [];
    for (let i = 0; i < 20000; i++) long.push(i * 3, (i * 7) % 500);
    const c = compactPoints(long);
    expect(c.length).toBeLessThanOrEqual(MAX_COORDS);
    expect(c.length % 2).toBe(0);
    expect(c.slice(0, 2)).toEqual([0, 0]);
    expect(c.slice(-2)).toEqual([19999 * 3, (19999 * 7) % 500]);
  });
  it('builds paths, hit tests and bounds', () => {
    expect(strokePath([1, 2])).toBe('M1 2h0.01');
    expect(strokePath([0, 0, 10, 10])).toBe('M0 0 L10 10');
    const s = strokesOf({ [strokeField('a')]: { c: '#000', w: 1, p: [0, 0, 50, 50] } });
    expect(strokesAt(s, 2, 2, 5)).toEqual(['a']);
    expect(strokesAt(s, 30, 0, 5)).toEqual([]);
    expect(bounds(s)).toEqual({ minX: 0, minY: 0, maxX: 50, maxY: 50 });
  });
});
