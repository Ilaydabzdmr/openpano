import { useEffect, useRef, useState } from 'react';

import { brushRadius, getPen } from '../pen';
import { blendAlong, eraseAlong, fillAt } from '../strokeEdit';
import type { Stroke } from '../types';

/** Silgi / karıştırma hareketi ve doldurma tıklaması. Parmak kalkana dek taslakta kalır: tek kayıt, tek geri alma adımı. */
export const useBrush = () => {
  const [draft, setDraft] = useState<Stroke[] | null>(null);
  const [missed, setMissed] = useState(0);
  useEffect(() => {
    if (!missed) return;
    const t = window.setTimeout(() => setMissed(0), 3000);
    return () => window.clearTimeout(t);
  }, [missed]);
  const run = useRef<{ base: Stroke[]; cur: Stroke[]; x: number; y: number } | null>(null);

  const move = (x: number, y: number, zoom: number) => {
    const g = run.current;
    const pen = getPen();
    const { tool } = pen;
    if (!g || tool === 'pen' || tool === 'fill') return;
    const sweep = { x0: g.x, y0: g.y, x1: x, y1: y };
    const next = (tool === 'eraser' ? eraseAlong : blendAlong)(g.cur, sweep, brushRadius(pen) / zoom);
    run.current = { ...g, cur: next, x, y };
    if (next !== g.cur) setDraft(next);
  };

  return {
    draft,
    /** Son doldurma tıklaması kapalı bir alana denk gelmedi. */
    missed: missed > 0,
    start: (strokes: Stroke[], x: number, y: number, zoom: number) => {
      run.current = { base: strokes, cur: strokes, x, y };
      const { tool, color } = getPen();
      if (tool !== 'fill') {
        move(x, y, zoom);
        return;
      }
      const next = fillAt(strokes, x, y, color, zoom);
      setMissed((n) => (next ? 0 : n + 1));
      if (!next) return;
      run.current.cur = next;
      setDraft(next);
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
