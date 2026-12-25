import { ViewportPortal, useViewport } from '@xyflow/react';

import { strokePath } from '../pen';
import type { RemoteInk } from '../hooks/useBoardSync';
import type { BoardCursor } from '../types';
import { cursorColor, shapeBody } from '../cursorShape';
import styles from './Board.module.css';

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
            <svg
              width="20"
              height="20"
              viewBox="0 0 20 20"
              data-kind={c.k ?? 'arrow'}
              dangerouslySetInnerHTML={{ __html: shapeBody(c.k ?? 'arrow', color) }}
            />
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
