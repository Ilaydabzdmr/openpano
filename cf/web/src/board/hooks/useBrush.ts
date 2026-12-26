import { useRef, useState } from 'react';

import { BRUSH_RADIUS, getPen } from '../pen';
import { blendAlong, eraseAlong } from '../strokeEdit';
import type { Stroke } from '../types';

/** Silgi / karıştırma hareketi. Parmak kalkana dek taslakta kalır: tek kayıt, tek geri alma adımı. */
export const useBrush = () => {
  const [draft, setDraft] = useState<Stroke[] | null>(null);
  const run = useRef<{ base: Stroke[]; cur: Stroke[]; x: number; y: number } | null>(null);

  const move = (x: number, y: number, zoom: number) => {
    const g = run.current;
    const { tool } = getPen();
    if (!g || tool === 'pen') return;
    const sweep = { x0: g.x, y0: g.y, x1: x, y1: y };
    const next = (tool === 'eraser' ? eraseAlong : blendAlong)(g.cur, sweep, BRUSH_RADIUS[tool] / zoom);
    run.current = { ...g, cur: next, x, y };
    if (next !== g.cur) setDraft(next);
  };

  return {
    draft,
    start: (strokes: Stroke[], x: number, y: number, zoom: number) => {
      run.current = { base: strokes, cur: strokes, x, y };
      move(x, y, zoom);
    },
    move,
    /** Bir şey değiştiyse önceki ve sonraki hâli döner. */
    end: () => {
      const g = run.current;
      run.current = null;
      setDraft(null);
      return g && g.cur !== g.base ? { from: g.base, to: g.cur } : null;
    },
  };
};
