import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { loadCardHistory, type CardHistory, type HistoryEntry } from '../api';
import { Avatar, timeAgo } from './CardBody';
import styles from './Board.module.css';

/* Sağ tık: kartı kim ekledi, en son kim değiştirdi, kısa geçmiş. Veri sunucunun commit kayıtlarından gelir. */

export type InfoAt = { cardId: string; x: number; y: number };

const KIND: Record<string, string> = {
  note: 'Note',
  heading: 'Heading',
  todo: 'To-do',
  link: 'Link',
  image: 'Image',
  column: 'Column',
  board: 'Board',
  comment: 'Comment',
  table: 'Table',
  sketch: 'Sketch',
  swatch: 'Color',
  document: 'Document',
  audio: 'Audio',
  map: 'Map',
  video: 'Video',
  line: 'Line',
  file: 'File',
};

const VERB: Record<HistoryEntry['kind'], string> = {
  created: 'added it',
  restored: 'restored it',
  edited: 'edited',
  moved: 'moved',
  commented: 'commented',
  reacted: 'reacted',
  deleted: 'deleted it',
};

const full = (ms: number) => new Date(ms).toLocaleString('en-US', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const ago = (ms: number) => timeAgo(new Date(ms).toISOString());

const who = (h: CardHistory, e: HistoryEntry) => (e.srv ? { name: e.user || 'Someone', avatar: undefined } : (h.names[e.user] ?? { name: 'Former member', avatar: undefined }));

const Person = ({ h, e, label }: { h: CardHistory; e: HistoryEntry; label: string }) => {
  const p = who(h, e);
  return (
    <div className={styles.infoRow}>
      <span className={styles.infoLabel}>{label}</span>
      <span className={styles.infoWho}>
        <Avatar name={p.name} src={p.avatar} size={20} />
        <b>{p.name}</b>
      </span>
      <time className={styles.infoWhen} dateTime={new Date(e.at).toISOString()} title={full(e.at)}>
        {ago(e.at)}
      </time>
    </div>
  );
};

export const CardInfo = ({ at, boardId, branch, onClose, onEdit, onDelete }: { at: InfoAt; boardId: string; branch: string; onClose: () => void; onEdit?: () => void; onDelete?: () => void }) => {
  const box = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<CardHistory | null>(null);
  const [error, setError] = useState('');
  const [pos, setPos] = useState({ left: at.x, top: at.y });

  useEffect(() => {
    let live = true;
    setData(null);
    setError('');
    loadCardHistory(boardId, at.cardId, branch).then(
      (h) => live && setData(h),
      (e: unknown) => live && setError(e instanceof Error && e.message.endsWith(': 404') ? 'This card is not saved yet. Try again in a moment.' : 'Details could not be loaded.'),
    );
    return () => {
      live = false;
    };
  }, [boardId, branch, at.cardId]);

  // Ekrandan taşmasın; veri gelince boy değişir, yeniden sığdır.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(at.x, innerWidth - r.width - 8)), top: Math.max(8, Math.min(at.y, innerHeight - r.height - 8)) });
  }, [at.x, at.y, data, error]);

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

  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Card details"
      tabIndex={-1}
      className={`${styles.popover} ${styles.cardInfo}`}
      style={{ position: 'fixed', left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {onEdit ? (
        <div className={styles.menuList} role="menu" aria-label="Card menu">
          <button
            type="button"
            role="menuitem"
            className={styles.menuItem}
            onClick={() => {
              onEdit();
              onClose();
            }}
          >
            Edit
          </button>
          {onDelete ? (
            <button
              type="button"
              role="menuitem"
              className={`${styles.menuItem} ${styles.menuDanger}`}
              onClick={() => {
                onDelete();
                onClose();
              }}
            >
              Delete
            </button>
          ) : null}
          <div className={styles.menuDivider} />
        </div>
      ) : null}
      {error ? (
        <p className={styles.infoMuted} role="alert">
          {error}
        </p>
      ) : !data ? (
        <p className={styles.infoMuted} aria-busy="true">
          Loading details...
        </p>
      ) : (
        <>
          <div className={styles.infoHead}>
            <span>{KIND[data.kind] ?? data.kind}</span>
            <span className={styles.infoMuted}>
              {data.total} {data.total === 1 ? 'change' : 'changes'} · {data.people} {data.people === 1 ? 'person' : 'people'}
            </span>
          </div>
          {data.created ? <Person h={data} e={data.created} label="Added by" /> : <div className={styles.infoMuted}>Added before history was kept</div>}
          {data.edited ? <Person h={data} e={data.edited} label="Last edited" /> : null}
          {data.moved && (!data.edited || data.moved.at > data.edited.at) ? <Person h={data} e={data.moved} label="Last moved" /> : null}
          {data.events.length > 1 ? (
            <>
              <div className={styles.menuDivider} />
              <div className={styles.menuSection}>History</div>
              <ol className={styles.infoList}>
                {data.events.map((e, i) => (
                  <li key={i}>
                    <span>
                      <b>{who(data, e).name}</b> {VERB[e.kind]}
                      {e.count > 1 ? <span className={styles.infoMuted}> ×{e.count}</span> : null}
                      {e.srv ? <span className={styles.infoMuted}> (history)</span> : null}
                    </span>
                    <time className={styles.infoWhen} dateTime={new Date(e.at).toISOString()} title={full(e.at)}>
                      {ago(e.at)}
                    </time>
                  </li>
                ))}
              </ol>
            </>
          ) : null}
        </>
      )}
    </div>
  );
};
