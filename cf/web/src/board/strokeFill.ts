import polygonClipping, { type MultiPolygon, type Polygon, type Ring } from 'polygon-clipping';

import type { Stroke } from './types';

// Doldurma (Fill): çizgilerin çevrelediği alanı bulur ve çokgene çevirir.
// Dolgu da bir Stroke'tur: `fill` halkaların nokta sayılarıdır (ilki dış sınır, sonrakiler delik), `points` hepsinin ardışık noktaları.

const round = (v: number) => Math.round(v * 10) / 10;

export const fillRings = (s: Stroke): Ring[] => {
  let at = 0;
  return (s.fill ?? []).map((n) => {
    const ring: Ring = [];
    for (let i = 0; i < n; i += 1, at += 2) ring.push([s.points[at], s.points[at + 1]]);
    return ring;
  });
};

export const fillPath = (s: Stroke) => fillRings(s).map((r) => `M${r.map((p) => p.join(' ')).join('L')}Z`).join('');

const ringArea = (r: Ring) => {
  let sum = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i, i += 1) sum += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return Math.abs(sum) / 2;
};
const ringLength = (r: Ring) => r.reduce((sum, p, i) => sum + Math.hypot(p[0] - r[(i || r.length) - 1][0], p[1] - r[(i || r.length) - 1][1]), 0);
const polyArea = (p: Polygon) => p.reduce((sum, r, i) => (i ? sum - ringArea(r) : ringArea(r)), 0);

/** Kapalı halkayı sadeleştirir (Douglas-Peucker); sapma `tol` değerini geçmez. */
const simplify = (r: Ring, tol: number): Ring => {
  if (r.length < 5) return r;
  let far = 0;
  let best = -1;
  r.forEach((p, i) => {
    const d = Math.hypot(p[0] - r[0][0], p[1] - r[0][1]);
    if (d > best) [best, far] = [d, i];
  });
  const pts = [...r, r[0]];
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[far] = keep[pts.length - 1] = 1;
  const stack = [[0, far], [far, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = pts[b][0] - pts[a][0];
    const dy = pts[b][1] - pts[a][1];
    const len = Math.hypot(dx, dy);
    let max = tol;
    let at = -1;
    for (let i = a + 1; i < b; i += 1) {
      const ox = pts[i][0] - pts[a][0];
      const oy = pts[i][1] - pts[a][1];
      const d = len ? Math.abs(ox * dy - oy * dx) / len : Math.hypot(ox, oy);
      if (d > max) [max, at] = [d, i];
    }
    if (at < 0) continue;
    keep[at] = 1;
    stack.push([a, at], [at, b]);
  }
  return pts.slice(0, -1).filter((_, i) => keep[i]);
};

const toStroke = (color: string, size: number, rings: Ring[]): Stroke => ({
  color,
  size,
  points: rings.flatMap((r) => r.flatMap(([x, y]) => [round(x), round(y)])),
  fill: rings.map((r) => r.length),
});

/** Dolgudan bir alan çıkarır. Değişmezse `null`; ayrı düşen parçalar ayrı dolgu olur, kıymıklar atılır. */
const subtract = (s: Stroke, cut: Polygon, sliver: number): Stroke[] | null => {
  const poly = fillRings(s);
  let out: MultiPolygon;
  try {
    out = polygonClipping.difference(poly, cut);
  } catch {
    // Kütüphane nadiren çakışık kenarlarda pes eder: dolguyu bozmak yerine olduğu gibi bırak.
    return null;
  }
  if (Math.abs(polyArea(poly) - out.reduce((sum, p) => sum + polyArea(p), 0)) < 0.05) return null;
  return out.flatMap((p) => {
    // Kütüphane halkayı ilk noktayla kapatır; bizde kapanış örtük.
    const rings = p.map((r) => simplify(r.slice(0, -1), 0.1)).filter((r) => r.length > 2);
    if (!rings.length || polyArea(rings) < (sliver * ringLength(rings[0])) / 2) return [];
    return [toStroke(s.color, s.size, rings)];
  });
};

/** Silginin (iki ucu yuvarlak şerit) geçtiği yeri dolgudan keser. */
export const eraseFill = (s: Stroke, w: { x0: number; y0: number; x1: number; y1: number }, r: number): Stroke[] | null => {
  const turn = Math.atan2(w.y1 - w.y0, w.x1 - w.x0) - Math.PI / 2;
  const ring: Ring = [];
  for (let i = 0; i <= 12; i += 1) ring.push([w.x1 + r * Math.cos(turn + (Math.PI * i) / 12), w.y1 + r * Math.sin(turn + (Math.PI * i) / 12)]);
  for (let i = 0; i <= 12; i += 1) ring.push([w.x0 - r * Math.cos(turn + (Math.PI * i) / 12), w.y0 - r * Math.sin(turn + (Math.PI * i) / 12)]);
  return subtract(s, [ring], 0.2);
};

const MAX_CELLS = 1_000_000;
/** Elle çizilen şekil tam kapanmayabilir: ekranda bu kadar piksellik açıklıklar sırayla kapalı sayılır. */
const GAPS = [0, 6, 14, 24];

/** Tıklanan yeri çevreleyen alanı `color` ile doldurur. Kapalı alan yoksa `null`. `lines` sıklaştırılmış çizgiler olmalı. */
export const findRegion = (lines: Stroke[], x: number, y: number, zoom: number): { rings: Ring[]; cell: number } | null => {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of lines) {
    for (let i = 0; i < s.points.length; i += 2) {
      minX = Math.min(minX, s.points[i] - s.size);
      maxX = Math.max(maxX, s.points[i] + s.size);
      minY = Math.min(minY, s.points[i + 1] - s.size);
      maxY = Math.max(maxY, s.points[i + 1] + s.size);
    }
  }
  if (!(x > minX && x < maxX && y > minY && y < maxY)) return null;
  const cell = Math.max(0.25, 1 / zoom, Math.sqrt(((maxX - minX) * (maxY - minY)) / MAX_CELLS));
  const pad = Math.ceil(GAPS[GAPS.length - 1] / zoom / cell) + 3;
  minX -= pad * cell;
  minY -= pad * cell;
  const w = Math.ceil((maxX - minX) / cell) + pad;
  const h = Math.ceil((maxY - minY) / cell) + pad;
  const size = w * h;

  // Duvarlar: hücre başına çizginin yarı kalınlığı (hücre biriminde), 0 = boş.
  const wall = new Float32Array(size);
  for (const s of lines) {
    const p = s.points;
    const r = Math.max(s.size / 2 / cell, 0.75);
    for (let i = 0; i < p.length; i += 2) {
      const j = Math.max(0, i - 2);
      const ax = (p[j] - minX) / cell - 0.5;
      const ay = (p[j + 1] - minY) / cell - 0.5;
      const dx = (p[i] - p[j]) / cell;
      const dy = (p[i + 1] - p[j + 1]) / cell;
      const len = dx * dx + dy * dy;
      for (let cy = Math.ceil(Math.min(ay, ay + dy) - r); cy <= Math.max(ay, ay + dy) + r; cy += 1) {
        for (let cx = Math.ceil(Math.min(ax, ax + dx) - r); cx <= Math.max(ax, ax + dx) + r; cx += 1) {
          const t = len ? Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / len)) : 0;
          if (Math.hypot(cx - ax - t * dx, cy - ay - t * dy) <= r) wall[cy * w + cx] = Math.max(wall[cy * w + cx], r);
        }
      }
    }
  }

  // Her hücrenin en yakın duvara uzaklığı (iki geçişli yaklaşık dönüşüm).
  const dist = new Float32Array(size);
  for (let i = 0; i < size; i += 1) dist[i] = wall[i] ? 0 : 1e6;
  const D = Math.SQRT2;
  for (let cy = 1; cy < h - 1; cy += 1)
    for (let i = cy * w + 1; i < cy * w + w - 1; i += 1) dist[i] = Math.min(dist[i], dist[i - 1] + 1, dist[i - w] + 1, dist[i - w - 1] + D, dist[i - w + 1] + D);
  for (let cy = h - 2; cy > 0; cy -= 1)
    for (let i = cy * w + w - 2; i > cy * w; i -= 1) dist[i] = Math.min(dist[i], dist[i + 1] + 1, dist[i + w] + 1, dist[i + w + 1] + D, dist[i + w - 1] + D);

  const near = [1, -1, w, -w];
  const queue = new Int32Array(size);
  const seedAt = Math.floor((y - minY) / cell) * w + Math.floor((x - minX) / cell);
  const inner = (i: number) => i % w > 0 && i % w < w - 1 && i >= w && i < size - w;

  /** Tıklanan yerden, duvar aşmadan, duvara `clear` kadar uzak ilk hücre. Çizginin üstüne tıklandıysa hemen yanına kayar. */
  const findSeed = (clear: number) => {
    const seen = new Map([[seedAt, 0]]);
    for (const [i, depth] of seen) {
      if (dist[i] > clear) return i;
      if (depth > clear * 2 + 4) return -1;
      for (const n of near) if (inner(i + n) && !seen.has(i + n) && (dist[i + n] > 0 || dist[i] === 0)) seen.set(i + n, depth + 1);
    }
    return -1;
  };

  let label: Uint8Array | null = null;
  for (const gap of GAPS) {
    const clear = gap / zoom / cell / 2;
    const seed = findSeed(clear);
    if (seed < 0) continue;
    const mark = new Uint8Array(size);
    mark[seed] = 1;
    queue[0] = seed;
    let tail = 1;
    let closed = true;
    for (let head = 0; head < tail && closed; head += 1) {
      for (const n of near) {
        const j = queue[head] + n;
        if (!inner(j)) closed = false;
        else if (!mark[j] && dist[j] > clear) {
          mark[j] = 1;
          queue[tail++] = j;
        }
      }
    }
    if (!closed) continue;
    if (clear) {
      // Duvar kenarında ayrılan pay geri alınır: boş hücre en yakın bölgenin olur, açıklığın ortasında durulur.
      for (let i = 0; i < size; i += 1) {
        if (mark[i] || dist[i] <= clear || !inner(i)) continue;
        mark[i] = 2;
        queue[tail++] = i;
      }
      for (let head = 0; head < tail; head += 1) {
        for (const n of near) {
          const j = queue[head] + n;
          if (!inner(j) || mark[j] || !dist[j]) continue;
          mark[j] = mark[queue[head]];
          queue[tail++] = j;
        }
      }
    }
    label = mark;
    break;
  }
  if (!label) return null;

  // Kenar çizginin altında kalsın: çizginin ortasına kadar taşır.
  let tail = 0;
  const depth = new Uint16Array(size);
  for (let i = 0; i < size; i += 1) if (label[i] === 1) queue[tail++] = i;
  for (let head = 0; head < tail; head += 1) {
    for (const n of near) {
      const j = queue[head] + n;
      if (!wall[j] || label[j] === 1 || depth[queue[head]] + 1 > Math.ceil(wall[j]) || !inner(j)) continue;
      label[j] = 1;
      depth[j] = depth[queue[head]] + 1;
      queue[tail++] = j;
    }
  }

  // Sınırı hücre kenarlarından izle. Köşe başına yön bitleri: 0 sağ, 1 aşağı, 2 sol, 3 yukarı.
  const edges = new Uint8Array(size);
  const on = (i: number) => label[i] === 1;
  for (let k = 0; k < tail; k += 1) {
    const i = queue[k];
    if (!on(i - w)) edges[i] |= 1;
    if (!on(i + 1)) edges[i + 1] |= 2;
    if (!on(i + w)) edges[i + w + 1] |= 4;
    if (!on(i - 1)) edges[i + w] |= 8;
  }
  const step = [1, w, -1, -w];
  const rings: Ring[] = [];
  for (let start = 0; start < size; start += 1) {
    while (edges[start]) {
      const ring: Ring = [];
      let i = start;
      let dir = [0, 1, 2, 3].find((d) => edges[i] & (1 << d))!;
      do {
        edges[i] &= ~(1 << dir);
        const j = i + step[dir];
        ring.push([minX + (((i % w) + (j % w)) / 2) * cell, minY + ((Math.floor(i / w) + Math.floor(j / w)) / 2) * cell]);
        i = j;
        const next = [dir + 1, dir, dir + 3].map((d) => d % 4).find((d) => edges[i] & (1 << d));
        if (next === undefined) break;
        dir = next;
      } while (i !== start || edges[i]);
      const r = simplify(ring, cell * 0.6);
      if (r.length > 2 && ringArea(r) > 4 * cell * cell) rings.push(r);
    }
  }
  if (!rings.length) return null;
  rings.sort((a, b) => ringArea(b) - ringArea(a));
  return { rings, cell };
};

/** Yeni dolguyu çizgilerin altına koyar; aynı yerdeki eski dolgunun üstüne binmez, yerini alır. */
export const placeFill = (strokes: Stroke[], region: { rings: Ring[]; cell: number }, color: string): Stroke[] => {
  const fresh = toStroke(color, round(Math.max(1, region.cell)), region.rings);
  const next = strokes.flatMap((s) => (s.fill ? (subtract(s, fillRings(fresh), region.cell * 2) ?? [s]) : [s]));
  const at = next.findLastIndex((s) => s.fill) + 1;
  return [...next.slice(0, at), fresh, ...next.slice(at)];
};
