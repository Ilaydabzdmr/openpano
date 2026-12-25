import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { EdgeStyle } from '../types';
import styles from './Board.module.css';

/* Pano boşluğuna ya da bir bağlantıya sağ tık: tarayıcı menüsü yerine küçük kendi menümüz. */

export type CanvasMenuAt = { kind: 'edge'; id: string; x: number; y: number } | { kind: 'pane'; x: number; y: number; flow: { x: number; y: number } };

export const CanvasMenu = ({
  at,
  edgeStyle,
  readOnly,
  onClose,
  onRemove,
  onStyle,
  onAddNote,
}: {
  at: CanvasMenuAt;
  edgeStyle: EdgeStyle;
  readOnly: boolean;
  onClose: () => void;
  onRemove: () => void;
  onStyle: (s: EdgeStyle) => void;
  onAddNote: () => void;
}) => {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(at.x, innerWidth - r.width - 8)), top: Math.max(8, Math.min(at.y, innerHeight - r.height - 8)) });
  }, [at.x, at.y]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    addEventListener('pointerdown', down, true);
    addEventListener('keydown', key);
    addEventListener('resize', onClose);
    addEventListener('wheel', onClose, { passive: true });
    return () => {
      removeEventListener('pointerdown', down, true);
      removeEventListener('keydown', key);
      removeEventListener('resize', onClose);
      removeEventListener('wheel', onClose);
    };
  }, [onClose]);

  useEffect(() => box.current?.focus(), []);

  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return (
    <div
      ref={box}
      role="menu"
      aria-label={at.kind === 'edge' ? 'Connection menu' : 'Board menu'}
      tabIndex={-1}
      className={`${styles.popover} ${styles.cardInfo}`}
      style={{ position: 'fixed', left: pos.left, top: pos.top, width: 'auto', minWidth: 190 }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {readOnly ? (
        <p className={styles.infoMuted}>Read-only</p>
      ) : at.kind === 'edge' ? (
        <div className={styles.menuList}>
          <button type="button" role="menuitem" className={styles.menuItem} onClick={run(() => onStyle({ ...edgeStyle, endArrow: edgeStyle.endArrow === false }))}>
            {edgeStyle.endArrow === false ? 'Add arrowhead' : 'Remove arrowhead'}
          </button>
          <button type="button" role="menuitem" className={styles.menuItem} onClick={run(() => onStyle({ ...edgeStyle, startArrow: !edgeStyle.startArrow }))}>
            {edgeStyle.startArrow ? 'Remove start arrow' : 'Add start arrow'}
          </button>
          <button type="button" role="menuitem" className={styles.menuItem} onClick={run(() => onStyle({ ...edgeStyle, dashed: !edgeStyle.dashed }))}>
            {edgeStyle.dashed ? 'Solid line' : 'Dashed line'}
          </button>
          <button type="button" role="menuitem" className={`${styles.menuItem} ${styles.menuDanger}`} onClick={run(onRemove)}>
            Remove connection
          </button>
        </div>
      ) : (
        <div className={styles.menuList}>
          <button type="button" role="menuitem" className={styles.menuItem} onClick={run(onAddNote)}>
            Add note here
          </button>
        </div>
      )}
    </div>
  );
};
