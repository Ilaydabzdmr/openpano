import { useSyncExternalStore } from 'react';

// Çizim kalemi (Draw aracı ve eskiz kartı ortak kullanır).
export type Pen = { color: string; size: number; eraser: boolean };

let pen: Pen = { color: '#4C7CF5', size: 3, eraser: false };
const listeners = new Set<() => void>();

export const setPen = (patch: Partial<Pen>) => {
  pen = { ...pen, ...patch };
  listeners.forEach((l) => l());
};

export const getPen = () => pen;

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

/** Silgi: noktası yarıçap içinde kalan çizgileri siler. */
export const eraseAt = <T extends { points: number[] }>(strokes: T[], x: number, y: number, radius: number) =>
  strokes.filter((s) => {
    for (let i = 0; i < s.points.length; i += 2) {
      if ((s.points[i] - x) ** 2 + (s.points[i + 1] - y) ** 2 < radius ** 2) return false;
    }
    return true;
  });
