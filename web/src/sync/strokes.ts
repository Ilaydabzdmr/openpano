// Strokes of sketch and drawing cards (server/internal/doc/strokes.go).
// A stroke is one field `strokes.<id>` of its card: {c: color, w: width, p: [x0,y0,x1,y1,...]}.
// It never changes; deleting it writes "". Two people drawing at once write different fields.

export type Stroke = { id: string; c: string; w: number; p: number[] };

/** Server limits (the same numbers as in strokes.go). */
export const MAX_COORDS = 4000;
export const MAX_STROKES_PER_CARD = 2000;

const PREFIX = 'strokes.';

export const strokeField = (id: string) => PREFIX + id;

/** Live strokes of a card, in a stable order (id), from its field map. "" (deleted) and null (unset) are skipped. */
export const strokesOf = (fields: Record<string, unknown>): Stroke[] => {
  const out: Stroke[] = [];
  for (const [name, v] of Object.entries(fields)) {
    if (!name.startsWith(PREFIX) || typeof v !== 'object' || v === null) continue;
    const s = v as { c?: unknown; w?: unknown; p?: unknown };
    if (typeof s.c !== 'string' || typeof s.w !== 'number' || !Array.isArray(s.p) || s.p.length < 2) continue;
    out.push({ id: name.slice(PREFIX.length), c: s.c, w: s.w, p: s.p as number[] });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
};

/** How many stroke fields a card holds, deleted ones included: the server counts those too. */
export const strokeFieldCount = (fields: Record<string, unknown>) => Object.keys(fields).filter((n) => n.startsWith(PREFIX)).length;

/** Rounds to one decimal, drops points closer than `min` to the last kept one, and thins the rest to fit the server limit. */
export const compactPoints = (points: number[], min = 1): number[] => {
  const out: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = Math.round(points[i] * 10) / 10;
    const y = Math.round(points[i + 1] * 10) / 10;
    const n = out.length;
    if (n >= 2 && Math.hypot(x - out[n - 2], y - out[n - 1]) < min) continue;
    out.push(x, y);
  }
  if (out.length <= MAX_COORDS) return out;
  const keep = Math.floor(MAX_COORDS / 2);
  const thin: number[] = [];
  for (let k = 0; k < keep; k++) {
    const i = Math.round((k * (out.length / 2 - 1)) / (keep - 1)) * 2;
    thin.push(out[i], out[i + 1]);
  }
  return thin;
};

/** A smooth SVG path through the points. */
export const strokePath = (p: number[]): string => {
  if (p.length < 4) return p.length === 2 ? `M${p[0]} ${p[1]}h0.01` : '';
  let d = `M${p[0]} ${p[1]}`;
  for (let i = 2; i < p.length - 2; i += 2) {
    d += ` Q${p[i]} ${p[i + 1]} ${(p[i] + p[i + 2]) / 2} ${(p[i + 1] + p[i + 3]) / 2}`;
  }
  return `${d} L${p[p.length - 2]} ${p[p.length - 1]}`;
};

/** Ids of the strokes with a point within `radius` of (x, y). */
export const strokesAt = (strokes: Stroke[], x: number, y: number, radius: number): string[] =>
  strokes
    .filter((s) => {
      for (let i = 0; i + 1 < s.p.length; i += 2) if ((s.p[i] - x) ** 2 + (s.p[i + 1] - y) ** 2 < radius ** 2) return true;
      return false;
    })
    .map((s) => s.id);

/** Bounding box of strokes. */
export const bounds = (strokes: Stroke[]) => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of strokes) {
    for (let i = 0; i + 1 < s.p.length; i += 2) {
      minX = Math.min(minX, s.p[i]); maxX = Math.max(maxX, s.p[i]);
      minY = Math.min(minY, s.p[i + 1]); maxY = Math.max(maxY, s.p[i + 1]);
    }
  }
  return { minX, minY, maxX, maxY };
};
