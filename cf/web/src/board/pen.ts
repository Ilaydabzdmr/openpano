import { useSyncExternalStore } from 'react';

// Çizim kalemi (Draw aracı ve eskiz kartı ortak kullanır).
export type PenTool = 'pen' | 'fill' | 'eraser' | 'blend';
export type Pen = { color: string; size: number; tool: PenTool };

let pen: Pen = { color: '#4C7CF5', size: 3, tool: 'pen' };
const listeners = new Set<() => void>();

export const setPen = (patch: Partial<Pen>) => {
  pen = { ...pen, ...patch };
  listeners.forEach((l) => l());
};

export const getPen = () => pen;

/** Boy seçimi silgide ve Blend'de kalır (fırçanın boyu olur), öbürlerinde kaleme döner. */
export const pickSize = (size: number) => setPen({ size, tool: pen.tool === 'blend' || pen.tool === 'eraser' ? pen.tool : 'pen' });

/** Renk seçimi doldurma aracında kalır, öbürlerinde kaleme döner. */
export const pickColor = (color: string) => setPen({ color, tool: pen.tool === 'fill' ? 'fill' : 'pen' });

export const usePen = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pen,
  );

/** Şu an çizilen yerin (pano çizim modu ya da açık eskiz kartı) geri al / yinele işleyicisi. Ctrl+Z buna gider. */
export type PenHistory = { undo: () => void; redo: () => void };
let penHistory: PenHistory | null = null;
export const setPenHistory = (h: PenHistory | null) => {
  penHistory = h;
};
/** Yalnız kaydeden temizler (başka bir yer devralmışsa dokunmaz). */
export const clearPenHistory = (h: PenHistory) => {
  if (penHistory === h) penHistory = null;
};
export const getPenHistory = () => penHistory;

export const PEN_COLORS = ['#1E1E1E', '#8A8A8A', '#F0504F', '#FF8A3D', '#FFC93C', '#5CC94B', '#3FB3F0', '#4C7CF5', '#A06CF5', '#F25CB8', '#FFFFFF'];
export const PEN_SIZES = [2, 3, 6, 12];

/** Noktaları yumuşak bir SVG yoluna çevirir. */
export const strokePath = (points: number[]) => {
  if (points.length < 4) return points.length === 2 ? `M${points[0]} ${points[1]}h0.01` : '';
  let d = `M${points[0]} ${points[1]}`;
  for (let i = 2; i < points.length - 2; i += 2) {
    const mx = (points[i] + points[i + 2]) / 2;
    const my = (points[i + 1] + points[i + 3]) / 2;
    d += ` Q${points[i]} ${points[i + 1]} ${mx} ${my}`;
  }
  d += ` L${points[points.length - 2]} ${points[points.length - 1]}`;
  return d;
};

/** Noktalarına renk işlenmiş çizgiyi (bkz. strokeEdit) aynı renkli parçalara böler; eğri strokePath ile aynıdır. */
export const colorRuns = (points: number[], colors: string[]) => {
  const n = points.length / 2;
  if (n < 2) return [{ color: colors[0], d: strokePath(points) }];
  const runs: { color: string; d: string }[] = [];
  let x = points[0];
  let y = points[1];
  for (let i = 1; i < n; i += 1) {
    const last = i === n - 1;
    const px = points[i * 2];
    const py = points[i * 2 + 1];
    const ex = last ? px : (px + points[i * 2 + 2]) / 2;
    const ey = last ? py : (py + points[i * 2 + 3]) / 2;
    const part = last ? ` L${ex} ${ey}` : ` Q${px} ${py} ${ex} ${ey}`;
    const run = runs[runs.length - 1];
    if (run?.color === colors[i]) run.d += part;
    else runs.push({ color: colors[i], d: `M${x} ${y}${part}` });
    x = ex;
    y = ey;
  }
  return runs;
};

const BLEND_RADIUS: Record<number, number> = { 2: 10, 3: 18, 6: 30, 12: 48 };
const ERASER_RADIUS: Record<number, number> = { 2: 5, 3: 10, 6: 20, 12: 36 };
/** Fırça yarıçapı, ekran pikseli. Blend ve silgi seçili boya uyar. */
export const brushRadius = ({ tool, size }: Pick<Pen, 'tool' | 'size'>) => (tool === 'blend' ? (BLEND_RADIUS[size] ?? 18) : (ERASER_RADIUS[size] ?? 10));

const ring = (r: number) => {
  const c = r + 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${c * 2}" height="${c * 2}" fill="none"><circle cx="${c}" cy="${c}" r="${r}" stroke="#fff" stroke-width="3"/><circle cx="${c}" cy="${c}" r="${r}" stroke="#1E1E1E" stroke-width="1.2"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${c} ${c}, crosshair`;
};
/** İmleç: silgi ve karıştırmada etki alanını gösteren halka. */
export const penCursor = (p: Pen) => (p.tool === 'eraser' || p.tool === 'blend' ? ring(brushRadius(p)) : 'crosshair');
