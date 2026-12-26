// Canlı çizgi (ink) mesajının sunucu tarafı doğrulaması. Ayrıntı: protocol.ts

import type { InkStroke } from './protocol';

const INK_COLOR = /^#[0-9a-fA-F]{3,8}$/;

/** Canlı çizgi mesajını süzer: en çok 2000 çizgi (silgi çizgiyi parçalara böler), toplam 20 bin nokta, sonlu sayılar. */
export function validInk(scope: unknown, strokes: unknown): InkStroke[] | null {
  if (typeof scope !== 'string' || !scope || scope.length > 64 || !Array.isArray(strokes) || strokes.length > 2000) return null;
  let total = 0;
  const out: InkStroke[] = [];
  for (const s of strokes as unknown[]) {
    if (!s || typeof s !== 'object') return null;
    const { color, size, points, colors, fill } = s as Record<string, unknown>;
    if (typeof color !== 'string' || !INK_COLOR.test(color)) return null;
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0 || size > 64) return null;
    if (!Array.isArray(points) || points.length % 2) return null;
    total += points.length;
    if (total > 40000) return null;
    for (const v of points) if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    if (fill !== undefined) {
      // Dolgu: halka başına nokta sayısı; toplamı noktalarla tutmalı.
      if (!Array.isArray(fill) || !fill.length || fill.some((n) => !Number.isInteger(n) || n < 3)) return null;
      if ((fill as number[]).reduce((a, n) => a + n, 0) !== points.length / 2) return null;
      out.push({ color, size, points: points as number[], fill: fill as number[] });
      continue;
    }
    if (colors === undefined) {
      out.push({ color, size, points: points as number[] });
      continue;
    }
    if (!Array.isArray(colors) || colors.length !== points.length / 2) return null;
    for (const c of colors) if (typeof c !== 'string' || !INK_COLOR.test(c)) return null;
    out.push({ color, size, points: points as number[], colors: colors as string[] });
  }
  return out;
}
