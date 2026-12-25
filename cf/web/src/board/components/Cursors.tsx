import { ViewportPortal, useViewport } from '@xyflow/react';

import { strokePath } from '../pen';
import type { RemoteInk } from '../hooks/useBoardSync';
import type { BoardCursor } from '../types';
import styles from './Board.module.css';

// Okunaklı, birbirinden ayrışan imleç renkleri (beyaz tuvalde koyu yazıyla da, beyaz yazıyla da okunur).
const CURSOR_COLORS = ['#1a73e8', '#d93025', '#188038', '#e37400', '#9334e6', '#c5221f', '#007b83', '#b06000'];

/** Aynı kişi her zaman aynı rengi alır. */
const cursorColor = (key: string) => {
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return CURSOR_COLORS[Math.abs(hash) % CURSOR_COLORS.length];
};

type Props = { cursors: (BoardCursor & { x: number; y: number })[] };

/**
 * Panodaki diğer kişilerin imleçleri. Tuval koordinatında çizilir (kaydırınca yerinde kalır),
 * yakınlaştırmanın tersiyle ölçeklenir (ekranda hep aynı boyutta görünür).
 */
export const Cursors = ({ cursors }: Props) => {
  const { zoom } = useViewport();
  if (!cursors.length) return null;
  return (
    <ViewportPortal>
      {cursors.map((c) => {
        const color = cursorColor(c.key);
        return (
          <div
            key={c.key}
            className={styles.remoteCursor}
            style={{ transform: `translate(${c.x}px, ${c.y}px) scale(${1 / zoom})` }}
            aria-hidden="true"
          >
            <svg width="18" height="20" viewBox="0 0 18 20">
              <path d="M1 1l6.5 17 2.6-7.1L17 8.3z" fill={color} stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
            <span className={styles.remoteCursorName} style={{ background: color }}>
              {c.name}
            </span>
          </div>
        );
      })}
    </ViewportPortal>
  );
};

/** Başkalarının pano çizim modunda çizmekte olduğu çizgiler (tuval koordinatında). */
export const BoardInk = ({ inks }: { inks: RemoteInk[] }) => {
  const list = inks.filter((i) => i.scope === 'board');
  if (!list.length) return null;
  return (
    <ViewportPortal>
      <svg className={styles.remoteInk} width="1" height="1" aria-hidden="true">
        {list.flatMap((ink) =>
          ink.strokes.map((s, i) => (
            <path key={`${ink.key}:${i}`} d={strokePath(s.points)} stroke={s.color} strokeWidth={s.size} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          )),
        )}
      </svg>
    </ViewportPortal>
  );
};
