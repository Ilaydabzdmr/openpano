import { useState } from 'react';

import { uploadImage } from '../../images';
import { BOARD_ICONS, BOARD_LETTERS, parseBoardIcon } from '../boardIcons';
import { EMOJI_GROUPS, searchEmoji } from '../emoji';
import styles from './Board.module.css';

type Tab = 'recommended' | 'letters' | 'emoji' | 'upload';

const TABS: [Tab, string][] = [
  ['recommended', 'Suggested'],
  ['letters', 'Harfler ve rakamlar'],
  ['emoji', 'Emoji'],
  ['upload', 'Upload image'],
];

type Props = {
  icon?: string;
  cover?: string;
  /** undefined: varsayılan pano simgesine dön. */
  onIcon: (icon: string | undefined) => void;
  onCover: (url: string | undefined) => void;
};

const lowerTr = (v: string) => v.toLocaleLowerCase('tr-TR');

/** Pano kapağı seçici (Milanote: Board → Icon). Sol: kategoriler + arama, sağ: ızgara. */
export const BoardIconPicker = ({ icon, cover, onIcon, onCover }: Props) => {
  const [tab, setTab] = useState<Tab>('recommended');
  const [search, setSearch] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const q = lowerTr(search.trim());

  const iconButton = (id: string) => {
    const parsed = parseBoardIcon(`i:${id}`);
    if (parsed?.type !== 'icon') return null;
    const value = `i:${id}`;
    return (
      <button key={value} type="button" className={icon === value && !cover ? styles.on : ''} aria-label={`${id} simgesi`} onClick={() => onIcon(value)}>
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={parsed.icon.d} />
        </svg>
      </button>
    );
  };

  const textButton = (value: string, label: string, className?: string) => (
    <button key={value} type="button" className={`${className ?? ''} ${icon === value && !cover ? styles.on : ''}`} aria-label={label} onClick={() => onIcon(value)}>
      {value.slice(2)}
    </button>
  );

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    setUploading(true);
    try {
      const { url } = await uploadImage(file, { kind: 'boards' });
      onCover(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Image could not be uploaded.');
    } finally {
      setUploading(false);
    }
  };

  let grid;
  if (q) {
    const icons = BOARD_ICONS.filter((i) => lowerTr(i.words).includes(q) || i.id.includes(q));
    const emojis = searchEmoji(search).slice(0, 40);
    grid =
      icons.length || emojis.length ? (
        <div className={styles.iconGrid}>
          {icons.map((i) => iconButton(i.id))}
          {emojis.map(([e, name]) => textButton(`e:${e}`, name, styles.iconEmoji))}
        </div>
      ) : (
        <p className={styles.iconEmpty}>No results.</p>
      );
  } else if (tab === 'recommended') {
    grid = <div className={styles.iconGrid}>{BOARD_ICONS.map((i) => iconButton(i.id))}</div>;
  } else if (tab === 'letters') {
    grid = <div className={styles.iconGrid}>{BOARD_LETTERS.map((l) => textButton(`t:${l}`, l, styles.iconLetter))}</div>;
  } else if (tab === 'emoji') {
    grid = (
      <div className={styles.iconGrid}>
        {EMOJI_GROUPS.flatMap((g) => g.items).map(([e, name]) => textButton(`e:${e}`, name, styles.iconEmoji))}
      </div>
    );
  } else {
    grid = (
      <div className={styles.iconUpload}>
        {cover ? <img src={cover} alt="Current cover" /> : null}
        <label className={styles.iconUploadButton}>
          {uploading ? 'Uploading…' : cover ? 'Choose another image' : 'Choose an image'}
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading} onChange={(e) => void upload(e.target.files?.[0])} />
        </label>
        <span className={styles.iconHint}>PNG, JPG ya da WebP · en fazla 5 MB</span>
        {error ? (
          <span className={styles.iconError} role="alert">
            {error}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className={styles.iconPicker}>
      <div className={styles.iconSide}>
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={!q && tab === id ? styles.on : ''}
            onClick={() => {
              setTab(id);
              setSearch('');
            }}
          >
            {label}
          </button>
        ))}
        <input className={styles.iconSearch} type="search" placeholder="Search icons…" aria-label="Search icons" value={search} onChange={(e) => setSearch(e.target.value)} />
        {icon || cover ? (
          <button
            type="button"
            className={styles.iconReset}
            onClick={() => {
              onIcon(undefined);
              onCover(undefined);
            }}
          >
            Reset to default
          </button>
        ) : null}
      </div>
      <div className={styles.iconMain}>{grid}</div>
    </div>
  );
};
