// Differ kaydi (M8 8c1). Cekirdek yalniz kayit defterini bilir; yeni bir dosya turu
// (8c2: image, pdf) sadece register() cagirarak eklenir, bu dosya degismez.
import { diffContent, type Content, type DiffEntry } from './content';

export type Anchor =
  | { t: 'line'; path: string; side: 'a' | 'b'; line: number }
  | { t: 'card'; id: string }
  | { t: 'file'; path: string };

export type Side = { path: string; bytes?: Uint8Array; text?: string; content?: Content };

export type Hunk = { aStart: number; bStart: number; lines: { op: ' ' | '+' | '-'; text: string; a?: number; b?: number }[] };
export type DiffResult =
  | { kind: 'text'; hunks: Hunk[]; added: number; removed: number; truncated: boolean }
  | { kind: 'board'; entries: DiffEntry[]; truncated: boolean }
  | { kind: 'binary'; aSize: number; bSize: number; changed: boolean }
  | { kind: string; [k: string]: unknown };

export interface Differ {
  id: string;
  priority: number;
  /** Bu fark turu hangi yorum capalarini kabul eder. */
  anchors: Anchor['t'][];
  accepts(path: string, a: Side | null, b: Side | null): boolean;
  /** null donerse sonraki oncelikli differ denenir. */
  diff(a: Side | null, b: Side | null): DiffResult | null;
}

export class DifferRegistry {
  private list: Differ[] = [];
  register(d: Differ): this {
    this.list = this.list.filter((x) => x.id !== d.id);
    this.list.push(d);
    this.list.sort((x, y) => y.priority - x.priority);
    return this;
  }
  ids(): string[] {
    return this.list.map((d) => d.id);
  }
  get(id: string): Differ | undefined {
    return this.list.find((d) => d.id === id);
  }
  /** Onceligine gore ilk uygun ve sonuc veren differ. */
  run(path: string, a: Side | null, b: Side | null): { differ: Differ; result: DiffResult } | null {
    for (const d of this.list) {
      if (!d.accepts(path, a, b)) continue;
      const result = d.diff(a, b);
      if (result) return { differ: d, result };
    }
    return null;
  }
}

// ---------------------------------------------------------------- metin (Myers)

const MAX_LINES = 2000;
const MAX_D = 1500;
const CONTEXT = 3;

type Edit = { op: ' ' | '+' | '-'; a?: number; b?: number };

/** Myers O(ND). D tavani asilirsa ortayi tek blok degisiklik sayar. */
export const myers = (a: string[], b: string[]): Edit[] => {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) {
    ea--;
    eb--;
  }
  const out: Edit[] = [];
  for (let i = 0; i < s; i++) out.push({ op: ' ', a: i + 1, b: i + 1 });
  const A = a.slice(s, ea);
  const B = b.slice(s, eb);
  const mid = A.length || B.length ? core(A, B) : [];
  for (const e of mid) out.push({ op: e.op, a: e.a !== undefined ? e.a + s : undefined, b: e.b !== undefined ? e.b + s : undefined });
  for (let i = 0; i < a.length - ea; i++) out.push({ op: ' ', a: ea + i + 1, b: eb + i + 1 });
  return out;
};

const replaceAll = (A: string[], B: string[]): Edit[] => [
  ...A.map((_, i): Edit => ({ op: '-', a: i + 1 })),
  ...B.map((_, i): Edit => ({ op: '+', b: i + 1 })),
];

const core = (A: string[], B: string[]): Edit[] => {
  const n = A.length;
  const m = B.length;
  const max = Math.min(n + m, MAX_D);
  const off = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return replaceAll(A, B);
  const edits: Edit[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const pv = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && pv[off + k - 1] < pv[off + k + 1]);
    const pk = down ? k + 1 : k - 1;
    const px = pv[off + pk];
    const py = px - pk;
    while (x > px && y > py) {
      x--;
      y--;
      edits.push({ op: ' ', a: x + 1, b: y + 1 });
    }
    if (down) edits.push({ op: '+', b: py + 1 });
    else edits.push({ op: '-', a: px + 1 });
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    edits.push({ op: ' ', a: x + 1, b: y + 1 });
  }
  return edits.reverse();
};

export const textHunks = (aText: string, bText: string): { hunks: Hunk[]; added: number; removed: number; truncated: boolean } => {
  const split = (t: string) => (t === '' ? [] : t.replace(/\n$/, '').split('\n'));
  let a = split(aText);
  let b = split(bText);
  const truncated = a.length > MAX_LINES || b.length > MAX_LINES;
  a = a.slice(0, MAX_LINES);
  b = b.slice(0, MAX_LINES);
  const edits = myers(a, b);
  const lines = edits.map((e) => ({ ...e, text: e.op === '+' ? b[e.b! - 1] : a[e.a! - 1] }));
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.op === ' ') return;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(lines.length - 1, i + CONTEXT); j++) keep[j] = true;
  });
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  lines.forEach((l, i) => {
    if (!keep[i]) {
      cur = null;
      return;
    }
    if (!cur) {
      cur = { aStart: l.a ?? 0, bStart: l.b ?? 0, lines: [] };
      hunks.push(cur);
    }
    cur.lines.push(l);
  });
  return {
    hunks,
    added: lines.filter((l) => l.op === '+').length,
    removed: lines.filter((l) => l.op === '-').length,
    truncated,
  };
};

const TEXT_MAX = 1024 * 1024;
const textOf = (s: Side | null): string | null => {
  if (!s) return '';
  if (s.text !== undefined) return s.text.length > TEXT_MAX || s.text.includes('\0') ? null : s.text;
  if (s.bytes) {
    if (s.bytes.length > TEXT_MAX || s.bytes.includes(0)) return null;
    return new TextDecoder().decode(s.bytes);
  }
  return '';
};

export const textDiffer: Differ = {
  id: 'text',
  priority: 10,
  anchors: ['line', 'file'],
  accepts: (_p, a, b) => !(a?.content || b?.content),
  diff(a, b) {
    const x = textOf(a);
    const y = textOf(b);
    if (x === null || y === null) return null; // ikili ya da cok buyuk: binary'e dus
    return { kind: 'text', ...textHunks(x, y) };
  },
};

export const BOARD_PATH = '@board';

export const boardDiffer: Differ = {
  id: 'board',
  priority: 20,
  anchors: ['card'],
  accepts: (_p, a, b) => !!(a?.content || b?.content),
  diff(a, b) {
    const r = diffContent(a?.content ?? { cards: {}, edges: {}, dead: { cards: {}, edges: {} } }, b?.content ?? { cards: {}, edges: {}, dead: { cards: {}, edges: {} } });
    return { kind: 'board', entries: r.entries, truncated: r.truncated };
  },
};

const sizeOf = (s: Side | null) => s?.bytes?.length ?? s?.text?.length ?? 0;
export const binaryDiffer: Differ = {
  id: 'binary',
  priority: 0,
  anchors: ['file'],
  accepts: () => true,
  diff: (a, b) => ({ kind: 'binary', aSize: sizeOf(a), bSize: sizeOf(b), changed: sizeOf(a) !== sizeOf(b) || a?.bytes?.join() !== b?.bytes?.join() }),
};

/** Varsayilan kayit: 8c2'de image/pdf buraya (ya da baska yerden) register ile eklenir. */
export const defaultDiffers = (): DifferRegistry => new DifferRegistry().register(boardDiffer).register(textDiffer).register(binaryDiffer);
