import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';

import { fetchLinkPreview, newId } from '../api';
import { targetKey, useBoardActions, type Target } from '../context';
import { colName, evaluateTable } from '../formula';
import { hexToRgb, isDark, nearestColorName } from '../palette';
import { inksAt, useInk } from '../ink';
import { clearPenHistory, eraseAt, getPen, setPenHistory, strokePath, usePen } from '../pen';
import type {
  AudioData,
  CommentData,
  DocumentData,
  FileData,
  HeadingData,
  ImageData,
  LinkData,
  MapData,
  NoteData,
  SketchData,
  StackableData,
  Stroke,
  SwatchData,
  TableData,
  TodoData,
  VideoData,
  DrawingData,
  CellFormat,
} from '../types';
import { RichText } from './RichText';
import styles from './Board.module.css';

type BodyProps<T> = { data: T; target: Target; onChange: (patch: Partial<T>) => void; selected?: boolean };

/* ---------- Ortak küçük parçalar ---------- */

export const Icon = ({ d, size = 18, fill = false }: { d: string; size?: number; fill?: boolean }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill={fill ? 'currentColor' : 'none'}
    stroke={fill ? 'none' : 'currentColor'}
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
);

export const ICONS = {
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  file: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5',
  doc: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 13h7 M8.5 16.5h5',
  audio: 'M4 12h2 M8 8v8 M12 5v14 M16 9v6 M20 11v2',
  video: 'M4 6h12v12H4z M16 10l4-2.5v9L16 14',
  map: 'M9 4 3 6.5v13.5l6-2.5 6 2.5 6-2.5V4l-6 2.5z M9 4v13.5 M15 6.5V20',
  upload: 'M12 16V4 M7 9l5-5 5 5 M5 20h14',
  download: 'M12 4v12 M7 11l5 5 5-5 M5 20h14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20 20l-4-4',
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');

export const Avatar = ({ name, src, size = 26 }: { name: string; src?: string; size?: number }) =>
  src ? (
    <img className={styles.avatar} src={src} alt="" width={size} height={size} />
  ) : (
    <span className={styles.avatar} style={{ width: size, height: size, fontSize: size * 0.4 }} aria-hidden="true">
      {initials(name)}
    </span>
  );

const formatBytes = (n?: number) => (n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

const UploadButton = ({ target, accept, label }: { target: Target; accept: string; label: string }) => {
  const { uploadInto } = useBoardActions();
  return (
    <label className={`${styles.uploadButton} nodrag`}>
      {label}
      <input
        type="file"
        accept={accept}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) uploadInto(target, file);
          e.target.value = '';
        }}
      />
    </label>
  );
};

/* ---------- Not ve başlık ---------- */

const NoteBody = ({ data, target, onChange }: BodyProps<NoteData | HeadingData>) => {
  const { editing, getYDoc, canSeedY, yEpoch } = useBoardActions();
  const isEditing = editing === targetKey(target);
  // Yalnız tuvaldeki not kartı ortak düzenlenir (sütun içi, başlık ve belge penceresi değil).
  const ydoc = data.kind === 'note' && !target.itemId ? getYDoc(target.nodeId) : null;
  return (
    <div className={data.kind === 'heading' ? styles.headingPad : styles.pad}>
      <RichText
        key={ydoc ? yEpoch : 'plain'}
        ydoc={ydoc ?? undefined}
        seed={ydoc ? canSeedY(target.nodeId) : false}
        doc={data.doc}
        text={data.text}
        editable={isEditing}
        placeholder={data.kind === 'heading' ? 'Heading' : 'Write something…'}
        className={data.kind === 'heading' ? styles.headingText : undefined}
        onChange={(doc, text) => onChange({ doc, text })}
      />
    </div>
  );
};

/* ---------- Yapılacaklar ---------- */

const dueLabel = (due: string, time?: string) => {
  const date = new Date(`${due}T00:00:00`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((date.getTime() - today.getTime()) / 86400000);
  const day = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : date.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
  return { text: time ? `${day} ${time}` : day, overdue: diff < 0 };
};

const TodoBody = ({ data, target, onChange }: BodyProps<TodoData>) => {
  const { todoFocus, setTodoFocus, openPanel } = useBoardActions();
  const key = targetKey(target);
  const setItems = (items: TodoData['items']) => onChange({ items });
  const listRef = useRef<HTMLUListElement>(null);
  const focusRow = (index: number) =>
    requestAnimationFrame(() => listRef.current?.querySelectorAll<HTMLInputElement>(`.${styles.todoText}`)[index]?.focus());

  return (
    <div className={`${styles.pad} ${styles.todo}`}>
      {data.showTitle ? (
        <input
          className={`${styles.cardTitle} nodrag`}
          value={data.title}
          placeholder="Title"
          aria-label="List title"
          onChange={(e) => onChange({ title: e.target.value })}
        />
      ) : null}
      <ul className={styles.todoList} ref={listRef}>
        {data.items.map((item, index) => {
          const focused = todoFocus?.key === key && todoFocus.itemId === item.id;
          const due = item.due ? dueLabel(item.due, item.dueTime) : null;
          return (
            <li key={item.id} className={`${styles.todoRow} ${item.done ? styles.done : ''}`} style={{ paddingLeft: (item.level ?? 0) * 22 }}>
              <input
                type="checkbox"
                className={`${styles.check} nodrag`}
                checked={item.done}
                aria-label={item.done ? 'Mark as not done' : 'Mark as done'}
                onChange={(e) => setItems(data.items.map((i) => (i.id === item.id ? { ...i, done: e.target.checked } : i)))}
              />
              <div className={styles.todoMain}>
                <input
                  className={`${styles.todoText} nodrag`}
                  value={item.text}
                  placeholder="Task"
                  aria-label={`Task ${index + 1}`}
                  onFocus={() => setTodoFocus({ key, itemId: item.id })}
                  onChange={(e) => setItems(data.items.map((i) => (i.id === item.id ? { ...i, text: e.target.value } : i)))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const next = [...data.items];
                      next.splice(index + 1, 0, { id: newId(), text: '', done: false, level: item.level });
                      setItems(next);
                      focusRow(index + 1);
                    }
                    if (e.key === 'Tab') {
                      e.preventDefault();
                      const level = Math.max(0, Math.min(3, (item.level ?? 0) + (e.shiftKey ? -1 : 1)));
                      setItems(data.items.map((i) => (i.id === item.id ? { ...i, level } : i)));
                    }
                    if (e.key === 'Backspace' && item.text === '' && data.items.length > 1) {
                      e.preventDefault();
                      setItems(data.items.filter((i) => i.id !== item.id));
                      focusRow(Math.max(0, index - 1));
                    }
                  }}
                />
                {focused || due || item.assignee ? (
                  <div className={styles.todoMeta}>
                    <button type="button" className={`${styles.todoChip} ${due?.overdue && !item.done ? styles.overdue : ''} nodrag`} onMouseDown={(e) => e.preventDefault()} onClick={() => { setTodoFocus({ key, itemId: item.id }); openPanel('due'); }}>
                      {due ? `📅 ${due.text}` : 'Set due date'}
                    </button>
                    <button type="button" className={`${styles.todoChip} nodrag`} onMouseDown={(e) => e.preventDefault()} onClick={() => { setTodoFocus({ key, itemId: item.id }); openPanel('assign'); }}>
                      {item.assignee ? (
                        <>
                          <Avatar name={item.assignee.name} size={16} /> {item.assignee.name}
                        </>
                      ) : (
                        'Assign to'
                      )}
                    </button>
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        className={`${styles.addRow} nodrag`}
        onClick={() => {
          setItems([...data.items, { id: newId(), text: '', done: false }]);
          focusRow(data.items.length);
        }}
      >
        + Add task
      </button>
    </div>
  );
};

/* ---------- Bağlantı ---------- */

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** Bağlantı olarak yalnız http/https adres çıkar; veritabanına elle yazılmış `javascript:` vb. düşer. */
const safeHref = (value: string | undefined) => {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
};

/** Önizleme görseli/simgesi yalnız https olur (belge başka birinin yazdığı veri olabilir). */
const httpsSrc = (value: string | undefined) => (value && /^https:\/\//i.test(value) ? value : undefined);

const normalizeUrl = (value: string) => {
  const v = value.trim();
  if (!v) return '';
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
};

/** Kart yeni açılınca alana odaklanır (React Flow seçimi bitince). */
const useFocusOnMount = <T extends HTMLElement>(enabled = true) => {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!enabled) return;
    // React Flow yeni kartı ölçene kadar gizli tutar; odak tutana kadar birkaç kare dene.
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      const el = ref.current;
      if (el) el.focus();
      if ((!el || document.activeElement !== el) && ++tries < 20) frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [enabled]);
  return ref;
};

const LinkBody = ({ data, onChange }: BodyProps<LinkData>) => {
  const [draft, setDraft] = useState('');
  const host = hostOf(data.url);
  const inputRef = useFocusOnMount<HTMLInputElement>();

  useEffect(() => {
    if (!host || data.preview) return;
    let active = true;
    fetchLinkPreview(data.url)
      .then((preview) => active && onChange({ preview: preview ?? {}, ...(preview?.title && !data.title ? { title: preview.title } : {}) }))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [data.url]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!host) {
    return (
      <div className={`${styles.pad} ${styles.link}`}>
        <span className={styles.linkGlyph}>
          <Icon d={ICONS.link} size={16} />
        </span>
        <input
          className={`${styles.urlInput} nodrag`}
          value={draft}
          placeholder="Enter a link URL"
          aria-label="Address"
          inputMode="url"
          ref={inputRef}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onChange({ url: normalizeUrl(draft) })}
          onBlur={() => draft.trim() && onChange({ url: normalizeUrl(draft) })}
        />
      </div>
    );
  }
  const image = httpsSrc(data.preview?.image);
  const icon = httpsSrc(data.preview?.icon);
  const showPreview = data.showPreview !== false && Boolean(image);
  const showInfo = data.showInfo !== false;
  return (
    <div className={styles.linkCard}>
      {showPreview ? <img className={styles.linkImage} src={image} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.display = 'none')} /> : null}
      {showInfo || !showPreview ? (
        <div className={styles.linkInfo}>
          <div className={styles.linkSite}>
            {icon ? <img src={icon} alt="" width={14} height={14} referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.display = 'none')} /> : <Icon d={ICONS.link} size={13} />}
            <span>{data.preview?.site || host}</span>
          </div>
          <a className={`${styles.linkTitle} nodrag`} href={safeHref(data.url)} target="_blank" rel="noreferrer noopener">
            {data.title || data.preview?.title || host}
          </a>
        </div>
      ) : null}
    </div>
  );
};

/* ---------- Görsel ---------- */

const ImageBody = ({ data, target, onChange }: BodyProps<ImageData>) => (
  <div className={styles.image}>
    {data.url ? (
      <img src={data.url} alt={data.caption || 'Image'} draggable={false} />
    ) : (
      <div className={styles.imageEmpty}>
        {data.uploading ? (
          <span className={styles.muted}>Loading…</span>
        ) : (
          <>
            <UploadButton target={target} accept="image/png,image/jpeg,image/webp,image/gif" label="Choose an image" />
            <span className={styles.muted}>or drop an image here</span>
            <input
              className={`${styles.urlInput} ${styles.center} nodrag`}
              placeholder="or paste a URL"
              aria-label="Image URL"
              onKeyDown={(e) => e.key === 'Enter' && onChange({ url: normalizeUrl(e.currentTarget.value) })}
              onBlur={(e) => e.target.value.trim() && onChange({ url: normalizeUrl(e.target.value) })}
            />
            {data.error ? <p className={styles.uploadError}>{data.error}</p> : null}
          </>
        )}
      </div>
    )}
  </div>
);

/* ---------- Yorum ---------- */

export const timeAgo = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
};

type Mention = { key: string; name: string };

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lowerTr = (v: string) => v.toLocaleLowerCase('en-US');

/** Yorum metnini, içindeki @etiketleri vurgulayarak basar. */
const MentionText = ({ text, mentions, meKey }: { text: string; mentions?: Mention[]; meKey: string }) => {
  if (!mentions?.length) return <>{text}</>;
  const byName = new Map(mentions.map((m) => [`@${m.name}`, m]));
  const re = new RegExp(`(${[...byName.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})`, 'g');
  return (
    <>
      {text.split(re).map((part, i) => {
        const m = byName.get(part);
        return m ? (
          <span key={i} className={`${styles.mention} ${m.key === meKey ? styles.mentionMe : ''}`}>
            {part}
          </span>
        ) : (
          part
        );
      })}
    </>
  );
};

/** İmlecin hemen solundaki "@sorgu"yu bulur (boşluklu adlar için en fazla 3 kelime). */
const mentionQuery = (value: string, caret: number) => {
  const before = value.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at === -1 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  if (query.includes('\n') || query.split(' ').length > 3 || query.length > 40) return null;
  return { start: at, query };
};

export const CommentThread = ({
  thread,
  onChange,
  autoFocus,
}: {
  thread: CommentData['thread'];
  onChange: (thread: CommentData['thread']) => void;
  autoFocus?: boolean;
}) => {
  const { me, members } = useBoardActions();
  const [draft, setDraft] = useState('');
  const [picked, setPicked] = useState<Mention[]>([]);
  const [query, setQuery] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  // Liste kartın overflow'una takılmasın diye sayfaya (portal) çizilir; konumu yazı kutusundan alınır.
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number } | null>(null);
  // autoFocus özniteliği yetmiyor: kart eklenince seçim/kenar çubuğu odağı geri alıyor.
  const inputRef = useFocusOnMount<HTMLTextAreaElement>(Boolean(autoFocus));
  const people = members.length ? members : [me];
  const candidates = query
    ? people.filter((p) => lowerTr(p.name).includes(lowerTr(query.query.trim()))).slice(0, 6)
    : [];

  const readQuery = (el: HTMLTextAreaElement) => {
    const q = mentionQuery(el.value, el.selectionStart ?? el.value.length);
    setQuery(q);
    setActive(0);
    const box = (el.parentElement ?? el).getBoundingClientRect();
    setAnchor(q ? { left: box.left, top: box.bottom + 4, width: box.width } : null);
  };

  const pick = (person: Mention) => {
    const el = inputRef.current;
    if (!query || !el) return;
    const caret = el.selectionStart ?? draft.length;
    const insert = `@${person.name} `;
    const next = draft.slice(0, query.start) + insert + draft.slice(caret);
    setDraft(next);
    setPicked((cur) => (cur.some((m) => m.key === person.key) ? cur : [...cur, { key: person.key, name: person.name }]));
    setQuery(null);
    const pos = query.start + insert.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    // Metinden silinmiş etiketler sayılmaz.
    const mentions = picked.filter((m) => text.includes(`@${m.name}`));
    onChange([
      ...thread,
      { id: newId(), authorKey: me.key, authorName: me.name, text, at: new Date().toISOString(), ...(mentions.length ? { mentions } : {}) },
    ]);
    setDraft('');
    setPicked([]);
    setQuery(null);
  };
  return (
    <div className={styles.thread}>
      {thread.map((entry) => (
        <div key={entry.id} className={styles.threadEntry}>
          <Avatar name={entry.authorName} />
          <div>
            <div className={styles.threadHead}>
              <strong>{entry.authorName}</strong> <span>{timeAgo(entry.at)}</span>
              {entry.authorKey === me.key ? (
                <button type="button" className="nodrag" aria-label="Delete comment" onClick={() => onChange(thread.filter((t) => t.id !== entry.id))}>
                  ×
                </button>
              ) : null}
            </div>
            <p>
              <MentionText text={entry.text} mentions={entry.mentions} meKey={me.key} />
            </p>
          </div>
        </div>
      ))}
      <div className={styles.threadInput}>
        <Avatar name={me.name} src={me.avatarUrl} />
        <div className={styles.threadBox}>
          <textarea
            className="nodrag nowheel"
            value={draft}
            rows={1}
            placeholder={thread.length ? 'Write a reply… (@ to mention)' : 'Write a comment… (@ to mention)'}
            ref={inputRef}
            role="combobox"
            aria-expanded={candidates.length > 0}
            aria-autocomplete="list"
            onChange={(e) => {
              setDraft(e.target.value);
              readQuery(e.target);
            }}
            onClick={(e) => readQuery(e.currentTarget)}
            onBlur={() => setQuery(null)}
            onKeyDown={(e) => {
              if (candidates.length) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const step = e.key === 'ArrowDown' ? 1 : -1;
                  setActive((i) => (i + step + candidates.length) % candidates.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  pick(candidates[Math.min(active, candidates.length - 1)]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setQuery(null);
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button type="button" className="nodrag" disabled={!draft.trim()} onClick={send}>
            Send
          </button>
          {candidates.length && anchor ? createPortal(
            <ul
              className={styles.mentionMenu}
              role="listbox"
              aria-label="Person to mention"
              style={{ left: anchor.left, top: anchor.top, minWidth: Math.max(200, anchor.width) }}
            >
              {candidates.map((p, i) => (
                <li key={p.key} role="option" aria-selected={i === active}>
                  <button
                    type="button"
                    className={i === active ? styles.on : ''}
                    // Tıklama textarea'nın blur'undan önce gelsin.
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(p);
                    }}
                    onMouseEnter={() => setActive(i)}
                  >
                    <Avatar name={p.name} src={p.avatarUrl} size={20} />
                    {p.name}
                    {p.key === me.key ? <span className={styles.mentionYou}>sen</span> : null}
                  </button>
                </li>
              ))}
            </ul>,
            document.body,
          ) : null}
        </div>
      </div>
    </div>
  );
};

const CommentBody = ({ data, target, onChange }: BodyProps<CommentData>) => {
  const { editing } = useBoardActions();
  // Yeni eklenen yorum kartında yazı alanı hemen odaklansın.
  const isNew = editing === targetKey(target) && data.thread.length === 0;
  const { me } = useBoardActions();
  const mentionedMe = data.thread.some((t) => t.authorKey !== me.key && t.mentions?.some((m) => m.key === me.key));
  return (
    <div className={`${styles.commentCard} ${mentionedMe ? styles.mentionedMe : ''}`}>
      {mentionedMe ? <div className={styles.mentionBadge}>You were mentioned</div> : null}
      <CommentThread thread={data.thread} onChange={(thread) => onChange({ thread })} autoFocus={isNew} />
    </div>
  );
};

/* ---------- Tablo ---------- */

const formatCell = (value: number | string, format: CellFormat | undefined) => {
  const type = format?.type ?? 'auto';
  if (value === '' || typeof value === 'string' && value.startsWith('#')) return String(value);
  const num = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  const isNum = value !== '' && Number.isFinite(num);
  switch (type) {
    case 'number':
      return isNum ? num.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(value);
    case 'currency':
      return isNum ? num.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : String(value);
    case 'percent':
      return isNum ? `${(num * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%` : String(value);
    case 'date': {
      const d = new Date(String(value));
      return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-US');
    }
    default:
      return typeof value === 'number' ? value.toLocaleString('en-US', { maximumFractionDigits: 6 }) : value;
  }
};

const TableBody = ({ data, target, onChange, selected }: BodyProps<TableData>) => {
  const { cellFocus, setCellFocus } = useBoardActions();
  const key = targetKey(target);
  const values = useMemo(() => evaluateTable(data.cells), [data.cells]);
  const [edit, setEdit] = useState<{ r: number; c: number; value: string } | null>(null);
  const focus = cellFocus?.key === key ? cellFocus : null;
  const cols = data.cells[0]?.length ?? 0;

  const setCell = (r: number, c: number, value: string) =>
    onChange({ cells: data.cells.map((row, ri) => (ri === r ? row.map((v, ci) => (ci === c ? value : v)) : row)) });

  const commit = (move?: [number, number]) => {
    if (!edit) return;
    setCell(edit.r, edit.c, edit.value);
    setEdit(null);
    if (move) {
      const r = Math.min(data.cells.length - 1, Math.max(0, edit.r + move[0]));
      const c = Math.min(cols - 1, Math.max(0, edit.c + move[1]));
      setCellFocus({ key, r, c });
    }
  };

  return (
    <div className={styles.table}>
      {data.showTitle ? (
        <input className={`${styles.tableTitle} nodrag`} value={data.title ?? ''} placeholder="Table title" onChange={(e) => onChange({ title: e.target.value })} />
      ) : null}
      <table>
        <thead>
          <tr>
            {selected ? <th className={styles.rowNum} /> : null}
            {data.cells[0]?.map((_, c) => (
              <th key={c}>{colName(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.cells.map((row, r) => (
            <tr key={r}>
              {selected ? <td className={styles.rowNum}>{r + 1}</td> : null}
              {row.map((raw, c) => {
                const format = data.formats?.[`${r}:${c}`];
                const isFocus = focus?.r === r && focus?.c === c;
                const isEdit = edit?.r === r && edit?.c === c;
                return (
                  <td
                    key={c}
                    className={`${isFocus ? styles.cellFocus : ''} ${selected ? 'nodrag' : ''}`}
                    style={{ textAlign: format?.align, background: format?.color, fontWeight: format?.bold ? 700 : undefined }}
                    onClick={() => selected && setCellFocus({ key, r, c })}
                    onDoubleClick={() => setEdit({ r, c, value: raw })}
                  >
                    {isEdit ? (
                      <input
                        className="nodrag"
                        autoFocus
                        value={edit.value}
                        onChange={(e) => setEdit({ ...edit, value: e.target.value })}
                        onBlur={() => commit()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commit([1, 0]);
                          if (e.key === 'Tab') {
                            e.preventDefault();
                            commit([0, e.shiftKey ? -1 : 1]);
                          }
                          if (e.key === 'Escape') setEdit(null);
                        }}
                      />
                    ) : format?.type === 'checkbox' ? (
                      <input
                        type="checkbox"
                        className={`${styles.check} nodrag`}
                        checked={raw === 'TRUE'}
                        onChange={(e) => setCell(r, c, e.target.checked ? 'TRUE' : '')}
                      />
                    ) : (
                      <span>{formatCell(values[r][c], format)}</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/* ---------- Eskiz ve serbest çizim ---------- */

export const StrokesSvg = ({ strokes, width, height }: { strokes: Stroke[]; width?: number; height?: number }) => (
  <svg className={styles.strokes} width={width} height={height}>
    {strokes.map((s, i) => (
      <path key={i} d={strokePath(s.points)} stroke={s.color} strokeWidth={s.size} fill="none" strokeLinecap="round" strokeLinejoin="round" />
    ))}
  </svg>
);

/** Çizginin değer imzası (eşitlemeden sonra nesne kimliği değişir, değer aynı kalır). */
const strokeSig = (s: Stroke) => `${s.color}|${s.size}|${s.points.join(',')}`;

/** İmzası eşleşen çizgileri listeden birer kez çıkarır. */
const withoutStrokes = (list: Stroke[], gone: Stroke[]) => {
  const left = new Map<string, number>();
  for (const g of gone) left.set(strokeSig(g), (left.get(strokeSig(g)) ?? 0) + 1);
  return list.filter((s) => {
    const n = left.get(strokeSig(s)) ?? 0;
    if (!n) return true;
    left.set(strokeSig(s), n - 1);
    return false;
  });
};

type SketchOp = { add: Stroke } | { remove: Stroke[] };

/** Kart içinde çizim: düzenleme modunda kalemle çizer. Geri alma yalnız kendi çizgilerine dokunur. */
const SketchBody = ({ data, target, onChange }: BodyProps<SketchData>) => {
  const { editing } = useBoardActions();
  const scope = targetKey(target);
  const isEditing = editing === scope;
  const pen = usePen();
  const { inks, sendInk } = useInk();
  const boxRef = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<Stroke | null>(null);
  const strokesRef = useRef(data.strokes);
  const changeRef = useRef(onChange);
  useLayoutEffect(() => {
    strokesRef.current = data.strokes;
    changeRef.current = onChange;
  });
  const past = useRef<SketchOp[]>([]);
  const future = useRef<SketchOp[]>([]);

  const commit = (next: Stroke[], op: SketchOp) => {
    strokesRef.current = next;
    changeRef.current({ strokes: next });
    past.current.push(op);
    future.current = [];
  };
  const erase = (x: number, y: number) => {
    const cur = strokesRef.current;
    const next = eraseAt(cur, x, y, 10);
    if (next.length === cur.length) return;
    const kept = new Set(next);
    commit(next, { remove: cur.filter((s) => !kept.has(s)) });
  };

  const history = useMemo(() => {
    const apply = (op: SketchOp, forward: boolean) => {
      const cur = strokesRef.current;
      const adds = 'add' in op ? [op.add] : op.remove;
      const isAdd = 'add' in op === forward;
      const next = isAdd ? [...cur, ...adds] : withoutStrokes(cur, adds);
      strokesRef.current = next;
      changeRef.current({ strokes: next });
    };
    return {
      undo: () => {
        const op = past.current.pop();
        if (!op) return;
        apply(op, false);
        future.current.push(op);
      },
      redo: () => {
        const op = future.current.pop();
        if (!op) return;
        apply(op, true);
        past.current.push(op);
      },
    };
  }, []);

  useEffect(() => {
    if (!isEditing) return;
    setPenHistory(history);
    return () => clearPenHistory(history);
  }, [history, isEditing]);

  // Çizilmekte olan çizgi başkalarına canlı gider. Bitince bir süre bekleyip silinir: kalıcı çizgi
  // eşitlemeyle gelene kadar karşı tarafta boşluk olmasın (gelince aynı çizgi zaten gizlenir).
  const inkSent = useRef(false);
  useEffect(() => {
    if (live) {
      inkSent.current = true;
      sendInk(scope, [live]);
      return;
    }
    if (!inkSent.current) return;
    const t = window.setTimeout(() => {
      inkSent.current = false;
      sendInk(scope, []);
    }, 1500);
    return () => window.clearTimeout(t);
  }, [live, scope, sendInk]);

  const have = useMemo(() => new Set(data.strokes.map(strokeSig)), [data.strokes]);
  const remote = inksAt(inks, scope).flatMap((i) => i.strokes.filter((st) => !have.has(strokeSig(st))));

  const point = (e: ReactPointerEvent) => {
    const box = boxRef.current!.getBoundingClientRect();
    const scale = box.width / boxRef.current!.offsetWidth || 1;
    return [Math.round(((e.clientX - box.left) / scale) * 10) / 10, Math.round(((e.clientY - box.top) / scale) * 10) / 10];
  };

  const shown = [...data.strokes, ...remote, ...(live ? [live] : [])];

  return (
    <div
      ref={boxRef}
      className={`${styles.sketch} ${isEditing ? `${styles.sketchEditing} nodrag nopan` : ''}`}
      style={{ cursor: isEditing ? (pen.eraser ? 'cell' : 'crosshair') : undefined }}
      onPointerDown={(e) => {
        if (!isEditing) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const [x, y] = point(e);
        if (getPen().eraser) {
          erase(x, y);
          return;
        }
        setLive({ color: pen.color, size: pen.size, points: [x, y] });
      }}
      onPointerMove={(e) => {
        if (!isEditing || e.buttons !== 1) return;
        const [x, y] = point(e);
        if (getPen().eraser) {
          erase(x, y);
          return;
        }
        setLive((s) => (s ? { ...s, points: [...s.points, x, y] } : s));
      }}
      onPointerUp={() => {
        if (live) commit([...strokesRef.current, live], { add: live });
        setLive(null);
      }}
    >
      <StrokesSvg strokes={shown} />
      {shown.length === 0 ? <span className={styles.sketchHint}>{isEditing ? 'Draw' : 'Double-click to draw'}</span> : null}
    </div>
  );
};

export const DrawingBody = ({ data }: { data: DrawingData }) => (
  <div className={styles.drawing}>
    <StrokesSvg strokes={data.strokes} />
  </div>
);

/* ---------- Renk ---------- */

const SwatchBody = ({ data, onChange }: BodyProps<SwatchData>) => (
  <div className={styles.swatchCard}>
    <label className={`${styles.swatchFace} nodrag`} style={{ background: data.hex, color: isDark(data.hex) ? '#fff' : 'var(--pastel-ink)' }}>
      <span>{data.display === 'rgb' ? hexToRgb(data.hex) : data.hex.toUpperCase()}</span>
      <input
        type="color"
        value={data.hex}
        aria-label="Change color"
        onChange={(e) => onChange({ hex: e.target.value.toUpperCase(), name: nearestColorName(e.target.value) })}
      />
    </label>
    <input className={`${styles.swatchName} nodrag`} value={data.name} aria-label="Color name" onChange={(e) => onChange({ name: e.target.value })} />
  </div>
);

/* ---------- Belge ---------- */

const DocumentBody = ({ data, target }: BodyProps<DocumentData>) => {
  const { openDocument } = useBoardActions();
  return (
    <div className={styles.documentCard} onDoubleClick={() => openDocument(target)}>
      <span className={styles.documentIcon}>
        <Icon d={ICONS.doc} size={30} />
      </span>
      <div className={styles.documentText}>
        <strong>{data.title || 'Untitled document'}</strong>
        <span>{(data.text ?? '').slice(0, 120) || 'Double-click to open'}</span>
      </div>
    </div>
  );
};

/* ---------- Ses, video, dosya ---------- */

const MediaEmpty = ({ target, data, accept, label, icon, children }: { target: Target; data: { uploading?: boolean; error?: string }; accept: string; label: string; icon: string; children?: React.ReactNode }) => (
  <div className={styles.mediaEmpty}>
    <Icon d={icon} size={26} />
    {data.uploading ? (
      <span className={styles.muted}>Loading…</span>
    ) : (
      <>
        <UploadButton target={target} accept={accept} label={label} />
        {children}
        {data.error ? <p className={styles.uploadError}>{data.error}</p> : null}
      </>
    )}
  </div>
);

const AudioBody = ({ data, target }: BodyProps<AudioData>) =>
  data.url ? (
    <div className={styles.audioCard}>
      <div className={styles.audioHead}>
        <span className={styles.audioIcon}>
          <Icon d={ICONS.audio} size={18} />
        </span>
        <strong>{data.name || 'Audio recording'}</strong>
      </div>
      <audio className="nodrag" controls src={data.url} preload="metadata" />
    </div>
  ) : (
    <MediaEmpty target={target} data={data} accept="audio/*" label="Choose an audio file" icon={ICONS.audio}>
      <span className={styles.muted}>MP3, WAV, OGG, M4A · 25 MB</span>
    </MediaEmpty>
  );

export const embedUrl = (url: string) => {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\.|^m\./, '');
    if (host === 'youtube.com' && u.searchParams.get('v')) return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(u.searchParams.get('v') ?? '')}`;
    if (host === 'youtube.com' && u.pathname.startsWith('/shorts/')) return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(u.pathname.split('/')[2] ?? '')}`;
    if (host === 'youtu.be') return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(u.pathname.slice(1))}`;
    if (host === 'vimeo.com' && /^\/\d+/.test(u.pathname)) return `https://player.vimeo.com/video${u.pathname}`;
    if (host === 'loom.com' && u.pathname.startsWith('/share/')) return `https://www.loom.com/embed/${encodeURIComponent(u.pathname.split('/')[2] ?? '')}`;
  } catch {
    return null;
  }
  return null;
};

const VideoUrlInput = ({ onChange }: { onChange: (patch: Partial<VideoData>) => void }) => {
  const ref = useFocusOnMount<HTMLInputElement>();
  return (
    <input
      ref={ref}
      className={`${styles.urlInput} ${styles.center} nodrag`}
      placeholder="YouTube, Vimeo or Loom URL"
      onKeyDown={(e) => e.key === 'Enter' && onChange({ url: normalizeUrl(e.currentTarget.value) })}
      onBlur={(e) => e.target.value.trim() && onChange({ url: normalizeUrl(e.target.value) })}
    />
  );
};

const VideoBody = ({ data, target, onChange }: BodyProps<VideoData>) => {
  const { editing } = useBoardActions();
  // Harita gibi: normalde kartın parçası (sürüklenir), oynatmak için çift tıkla.
  const live = editing === targetKey(target);
  if (!data.url) {
    return (
      <MediaEmpty target={target} data={data} accept="video/mp4,video/webm" label="Choose a video file" icon={ICONS.video}>
        <VideoUrlInput onChange={onChange} />
      </MediaEmpty>
    );
  }
  const embed = embedUrl(data.url);
  return (
    <div className={`${styles.videoCard} ${live ? styles.mediaLive : styles.mediaIdle}`}>
      {live ? null : <span className={styles.mapHint}>Double-click to play</span>}
      {embed ? (
        <iframe className={live ? 'nodrag' : undefined} tabIndex={live ? 0 : -1} src={embed} title={data.name || 'Video'} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" />
      ) : (
        <video className={live ? 'nodrag' : undefined} controls src={data.url} preload="metadata" />
      )}
    </div>
  );
};

const FileBody = ({ data, target }: BodyProps<FileData>) =>
  data.url ? (
    // Kart tutulup sürüklenebilsin diye bağlantı değil: çift tık açar, indirme soldaki "Download".
    <div
      className={styles.fileCard}
      title="Double-click to open"
      onDoubleClick={() => {
        const href = safeHref(data.url);
        if (href) window.open(href, '_blank', 'noopener,noreferrer');
      }}
    >
      <span className={styles.fileIcon}>
        <Icon d={ICONS.file} size={24} />
        <em>{(data.name.split('.').pop() ?? '').slice(0, 4).toUpperCase()}</em>
      </span>
      <span className={styles.fileText}>
        <strong>{data.name}</strong>
        <span>{formatBytes(data.size)}</span>
      </span>
    </div>
  ) : (
    <MediaEmpty target={target} data={data} accept="*/*" label="Choose a file" icon={ICONS.upload}>
      <span className={styles.muted}>PDF, Office, ZIP, metin · 25 MB</span>
    </MediaEmpty>
  );

/* ---------- Harita ---------- */

export const searchPlace = async (query: string) => {
  const response = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=tr&q=${encodeURIComponent(query)}`);
  const list = (await response.json()) as { lat: string; lon: string; display_name: string }[];
  return list[0] ? { lat: Number(list[0].lat), lon: Number(list[0].lon), place: list[0].display_name } : null;
};

export const MapSearch = ({ data, onChange, autoFocus }: { data: MapData; onChange: (patch: Partial<MapData>) => void; autoFocus?: boolean }) => {
  const [query, setQuery] = useState(data.query);
  const [state, setState] = useState<'idle' | 'busy' | 'none'>('idle');
  const inputRef = useFocusOnMount<HTMLInputElement>(autoFocus);
  const run = async () => {
    if (!query.trim()) return;
    setState('busy');
    const hit = await searchPlace(query).catch(() => null);
    if (!hit) {
      setState('none');
      return;
    }
    setState('idle');
    onChange({ query, ...hit });
  };
  return (
    <div className={styles.mapSearch}>
      <Icon d={ICONS.search} size={15} />
      <input
        className="nodrag"
        value={query}
        ref={inputRef}
        placeholder="Search for a place: Eiffel Tower"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void run()}
      />
      {state === 'busy' ? <span className={styles.muted}>…</span> : state === 'none' ? <span className={styles.muted}>Nothing found</span> : null}
    </div>
  );
};

const MapBody = ({ data, target, onChange }: BodyProps<MapData>) => {
  const { editing } = useBoardActions();
  // Milanote gibi: harita normalde kartın parçası (tutup sürüklenir); içinde gezinmek için çift tıkla.
  const live = editing === targetKey(target);
  if (data.lat == null || data.lon == null) {
    return (
      <div className={styles.mapEmpty}>
        <MapSearch data={data} onChange={onChange} autoFocus />
      </div>
    );
  }
  const zoom = data.zoom ?? 14;
  const d = 0.02 * 2 ** (14 - zoom);
  const bbox = [data.lon - d, data.lat - d / 2, data.lon + d, data.lat + d / 2].map((n) => n.toFixed(5)).join(',');
  return (
    <div className={`${styles.mapCard} ${live ? styles.mapLive : ''}`}>
      {live ? null : <span className={styles.mapHint}>Double-click to browse the map</span>}
      <iframe
        className={live ? 'nodrag nowheel' : undefined}
        tabIndex={live ? 0 : -1}
        title={data.place ?? 'Harita'}
        src={`https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${data.lat},${data.lon}`}
        sandbox="allow-scripts allow-same-origin"
      />
      <a className={`${styles.mapPlace} nodrag`} href={`https://www.openstreetmap.org/?mlat=${data.lat}&mlon=${data.lon}#map=${zoom}/${data.lat}/${data.lon}`} target="_blank" rel="noreferrer noopener">
        {data.place?.split(',').slice(0, 2).join(',') ?? data.query}
      </a>
    </div>
  );
};

/* ---------- Dağıtıcı ---------- */

/** Tuvalde ve sütun içinde aynı görünen kart içerikleri. */
export const StackableBody = ({ data, target, onChange, selected }: BodyProps<StackableData>) => {
  const change = onChange as (patch: object) => void;
  switch (data.kind) {
    case 'note':
    case 'heading':
      return <NoteBody data={data} target={target} onChange={change} />;
    case 'todo':
      return <TodoBody data={data} target={target} onChange={change} />;
    case 'link':
      return <LinkBody data={data} target={target} onChange={change} />;
    case 'image':
      return <ImageBody data={data} target={target} onChange={change} />;
    case 'comment':
      return <CommentBody data={data} target={target} onChange={change} />;
    case 'table':
      return <TableBody data={data} target={target} onChange={change} selected={selected} />;
    case 'sketch':
      return <SketchBody data={data} target={target} onChange={change} />;
    case 'swatch':
      return <SwatchBody data={data} target={target} onChange={change} />;
    case 'document':
      return <DocumentBody data={data} target={target} onChange={change} />;
    case 'audio':
      return <AudioBody data={data} target={target} onChange={change} />;
    case 'video':
      return <VideoBody data={data} target={target} onChange={change} />;
    case 'file':
      return <FileBody data={data} target={target} onChange={change} />;
    case 'map':
      return <MapBody data={data} target={target} onChange={change} />;
  }
};
