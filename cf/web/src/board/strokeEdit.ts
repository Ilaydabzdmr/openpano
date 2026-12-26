import { eraseFill, findRegion, placeFill } from './strokeFill';
import type { Stroke } from './types';

// Silgi ve renk karıştırma. Saf işlevler: değişmeyen çizginin (hiçbiri değişmediyse listenin) kimliği korunur.

/** Fırçanın son hareketi: önceki noktadan şimdikine. */
export type Sweep = { x0: number; y0: number; x1: number; y1: number };

const round = (v: number) => Math.round(v * 10) / 10;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

const distToSegment = (x: number, y: number, s: Sweep) => {
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((x - s.x0) * dx + (y - s.y0) * dy) / len)) : 0;
  return Math.hypot(x - s.x0 - t * dx, y - s.y0 - t * dy);
};

/** Çizginin kontrol noktalarının kutusu fırçanın alanına değiyor mu (kaba ön eleme; eğri bu kutudan taşmaz). */
const mayTouch = (points: number[], s: Sweep, r: number) => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    minX = Math.min(minX, points[i]);
    maxX = Math.max(maxX, points[i]);
    minY = Math.min(minY, points[i + 1]);
    maxY = Math.max(maxY, points[i + 1]);
  }
  return Math.min(s.x0, s.x1) - r <= maxX && Math.max(s.x0, s.x1) + r >= minX && Math.min(s.y0, s.y1) - r <= maxY && Math.max(s.y0, s.y1) + r >= minY;
};

/** Ekranda görünen eğriyi (bkz. strokePath) en çok `step` aralıklı noktalara açar. Zaten sıksa aynısını döner. */
export const densify = (s: Stroke, step: number): Stroke => {
  const p = s.points;
  const n = p.length / 2;
  let sparse = false;
  for (let i = 1; i < n && !sparse; i += 1) sparse = Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]) > step + 0.3;
  if (!sparse) return s;

  const points = [p[0], p[1]];
  const colors = s.colors ? [s.colors[0]] : undefined;
  let x = p[0];
  let y = p[1];
  const quad = (cx: number, cy: number, ex: number, ey: number, color?: string) => {
    const longest = Math.max(Math.hypot(cx - x, cy - y), Math.hypot(ex - cx, ey - cy));
    const parts = Math.max(1, Math.ceil((2 * longest) / step));
    for (let k = 1; k <= parts; k += 1) {
      const t = k / parts;
      points.push(round(mix(mix(x, cx, t), mix(cx, ex, t), t)), round(mix(mix(y, cy, t), mix(cy, ey, t), t)));
      if (colors && color) colors.push(color);
    }
    x = ex;
    y = ey;
  };
  for (let i = 1; i < n - 1; i += 1) quad(p[i * 2], p[i * 2 + 1], (p[i * 2] + p[i * 2 + 2]) / 2, (p[i * 2 + 1] + p[i * 2 + 3]) / 2, s.colors?.[i]);
  const ex = p[n * 2 - 2];
  const ey = p[n * 2 - 1];
  quad((x + ex) / 2, (y + ey) / 2, ex, ey, s.colors?.[n - 1]);
  return { ...s, points, ...(colors ? { colors } : {}) };
};

/** Silgi: çizginin yalnız fırçanın geçtiği yerini siler, kalan parçalar ayrı çizgi olur. */
export const eraseAlong = (strokes: Stroke[], sweep: Sweep, radius: number): Stroke[] => {
  let changed = false;
  const next = strokes.flatMap((stroke) => {
    // Kalan parçanın yuvarlak ucu silinen alana taşmasın diye çizginin yarı kalınlığı eklenir.
    const r = radius + stroke.size / 2;
    if (!mayTouch(stroke.points, sweep, r)) return [stroke];
    if (stroke.fill) {
      const left = eraseFill(stroke, sweep, r);
      if (!left) return [stroke];
      changed = true;
      return left;
    }
    const s = densify(stroke, Math.min(3, r / 2));
    const inside = (x: number, y: number) => distToSegment(x, y, sweep) < r;
    const n = s.points.length / 2;
    const pieces: Stroke[] = [];
    let points: number[] = [];
    let colors: string[] = [];
    let hit = false;
    const push = (x: number, y: number, i: number) => {
      points.push(round(x), round(y));
      if (s.colors) colors.push(s.colors[i]);
    };
    const flush = () => {
      if (points.length) pieces.push({ color: s.color, size: s.size, points, ...(s.colors ? { colors } : {}) });
      points = [];
      colors = [];
    };
    /** Dıştaki noktadan içtekine giderken sınırın geçildiği yer. */
    const edge = (out: number, into: number) => {
      let a = 0;
      let b = 1;
      const at = (t: number) => [mix(s.points[out * 2], s.points[into * 2], t), mix(s.points[out * 2 + 1], s.points[into * 2 + 1], t)] as const;
      for (let k = 0; k < 8; k += 1) {
        const m = (a + b) / 2;
        if (inside(...at(m))) b = m;
        else a = m;
      }
      return at(a);
    };
    let prevIn = false;
    for (let i = 0; i < n; i += 1) {
      const isIn = inside(s.points[i * 2], s.points[i * 2 + 1]);
      if (isIn) {
        hit = true;
        if (i && !prevIn) push(...edge(i - 1, i), i - 1);
        flush();
      } else {
        if (i && prevIn) push(...edge(i, i - 1), i);
        push(s.points[i * 2], s.points[i * 2 + 1], i);
      }
      prevIn = isIn;
    }
    if (!hit) return [stroke];
    flush();
    changed = true;
    return pieces;
  });
  return changed ? next : strokes;
};

/** Tıklanan kapalı alanı doldurur. Çevresi kapalı değilse `null`. */
export const fillAt = (strokes: Stroke[], x: number, y: number, color: string, zoom: number): Stroke[] | null => {
  const lines = strokes.filter((s) => !s.fill).map((s) => densify(s, 4 / zoom));
  const region = findRegion(lines, x, y, zoom);
  return region && placeFill(strokes, region, color);
};

/* ---------- Renk karıştırma ---------- */

type Lab = [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** Hex → OKLab: ara tonlar göze eşit aralıklı görünür, geçiş çamurlaşmaz. */
const hexToLab = (hex: string): Lab => {
  const h = hex.length < 6 ? [...hex.slice(1, 4)].map((c) => c + c).join('') : hex.slice(1, 7);
  const [r, g, b] = [0, 2, 4].map((i) => toLinear(parseInt(h.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};

const labToHex = ([L, a, b]: Lab) => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return `#${rgb.map((c) => Math.round(Math.max(0, Math.min(1, toGamma(Math.max(0, c)))) * 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
};

const STRENGTH = 0.35;

/** Tek fırça basışı: altındaki renkler ağırlıklı ortalamaya yaklaşır; etki kenara doğru söner, geçiş yumuşak olur. */
const dab = (strokes: Stroke[], x: number, y: number, radius: number): Stroke[] => {
  const at: Sweep = { x0: x, y0: y, x1: x, y1: y };
  const found: { index: number; stroke: Stroke; hits: { i: number; w: number; hex: string; lab: Lab }[] }[] = [];
  const seen = new Map<string, Lab>();
  const sum: Lab = [0, 0, 0];
  let total = 0;
  strokes.forEach((raw, index) => {
    if (raw.fill || !mayTouch(raw.points, at, radius)) return;
    const stroke = densify(raw, Math.min(3, radius / 4));
    const hits: (typeof found)[number]['hits'] = [];
    for (let i = 0; i < stroke.points.length / 2; i += 1) {
      const d = Math.hypot(stroke.points[i * 2] - x, stroke.points[i * 2 + 1] - y) / radius;
      if (d >= 1) continue;
      const hex = stroke.colors?.[i] ?? stroke.color;
      let lab = seen.get(hex);
      if (!lab) seen.set(hex, (lab = hexToLab(hex)));
      const w = (1 - d * d) ** 2;
      hits.push({ i, w, hex, lab });
      for (let k = 0; k < 3; k += 1) sum[k] += lab[k] * w * stroke.size;
      total += w * stroke.size;
    }
    if (hits.length) found.push({ index, stroke, hits });
  });
  // Tek renk varsa karışacak bir şey yok.
  if (seen.size < 2) return strokes;
  const goal = sum.map((v) => v / total) as Lab;
  let next = strokes;
  for (const { index, stroke, hits } of found) {
    let colors: string[] | null = null;
    for (const { i, w, hex, lab } of hits) {
      const c = labToHex(lab.map((v, k) => mix(v, goal[k], w * STRENGTH)) as Lab);
      if (c === hex.toUpperCase()) continue;
      colors ??= stroke.colors ? [...stroke.colors] : new Array<string>(stroke.points.length / 2).fill(stroke.color);
      colors[i] = c;
    }
    if (!colors) continue;
    if (next === strokes) next = [...strokes];
    next[index] = { ...stroke, colors };
  }
  return next;
};

/** Karıştırma fırçası: hareket boyunca sık aralıkla basar, hızlı çekişte boşluk kalmaz. */
export const blendAlong = (strokes: Stroke[], s: Sweep, radius: number): Stroke[] => {
  const length = Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
  const count = Math.max(1, Math.ceil(length / (radius / 4)));
  let next = strokes;
  for (let k = 1; k <= count; k += 1) next = dab(next, mix(s.x0, s.x1, k / count), mix(s.y0, s.y1, k / count), radius);
  return next;
};

/* ---------- Değer karşılaştırma ve geri alma (eskiz kartı) ---------- */

/** Çizginin değer imzası (eşitlemeden sonra nesne kimliği değişir, değer aynı kalır). */
export const strokeSig = (s: Stroke) => `${s.color}|${s.size}|${s.points.join(',')}|${s.colors?.join(',') ?? ''}|${s.fill?.join(',') ?? ''}`;

const without = (list: Stroke[], gone: Stroke[]) => {
  const left = new Map<string, number>();
  for (const g of gone) left.set(strokeSig(g), (left.get(strokeSig(g)) ?? 0) + 1);
  return list.filter((s) => {
    const n = left.get(strokeSig(s)) ?? 0;
    if (!n) return true;
    left.set(strokeSig(s), n - 1);
    return false;
  });
};

/** `from` → `to` değişikliğini güncel listeye uygular; arada başkasının eklediği çizgilere dokunmaz. */
export const applyChange = (cur: Stroke[], from: Stroke[], to: Stroke[]): Stroke[] => {
  if (cur === from || (cur.length === from.length && cur.every((s, i) => s === from[i] || strokeSig(s) === strokeSig(from[i])))) return to;
  const removed = without(from, to);
  const added = without(to, from);
  const rest = without(cur, removed);
  const first = cur.findIndex((s, i) => rest[i] !== s);
  // Dolgu hep çizgilerin altında kalır.
  const end = added.length && added.every((s) => s.fill) ? rest.findLastIndex((s) => s.fill) + 1 : rest.length;
  const at = removed.length && first >= 0 ? first : end;
  return [...rest.slice(0, at), ...added, ...rest.slice(at)];
};
