import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { ApiError, deleteProject, updateProject, type Project } from './api';
import homeStyles from './Home.module.css';
import styles from './Project.module.css';

/* Sağ tık menüsü: yalnız projenin sahibine açılır (sunucu da PATCH/DELETE'i yalnız owner'a verir). */

export type MenuAt = { project: Project; x: number; y: number };
type Mode = 'rename' | 'describe' | 'delete' | null;

const useEscape = (onClose: () => void) =>
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

export const ProjectMenu = ({
  at,
  onClose,
  onChanged,
  onDeleted,
}: {
  at: MenuAt;
  onClose: () => void;
  onChanged: (id: string, patch: { name: string; description: string }) => void;
  onDeleted: (id: string) => void;
}) => {
  const [mode, setMode] = useState<Mode>(null);
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });

  // Ekrandan taşmasın.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(at.x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(at.y, window.innerHeight - r.height - 8)) });
    el.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [at.x, at.y, mode]);

  useEffect(() => {
    if (mode) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const items = [...(box.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [mode, onClose]);

  const p = at.project;
  if (mode === 'rename' || mode === 'describe')
    return <EditDialog project={p} focus={mode} onClose={onClose} onSaved={(patch) => (onChanged(p.id, patch), onClose())} />;
  if (mode === 'delete') return <DeleteDialog project={p} onClose={onClose} onDeleted={() => (onDeleted(p.id), onClose())} />;

  const item = (label: string, run: () => void, danger = false) => (
    <button type="button" role="menuitem" className={homeStyles.menuItem} data-danger={danger || undefined} onClick={run}>
      {label}
    </button>
  );
  return (
    <div ref={box} className={homeStyles.menu} role="menu" aria-label={`${p.name} actions`} style={pos} onContextMenu={(e) => e.preventDefault()}>
      {item('Open', () => navigate(`/p/${p.id}`))}
      {item('Rename', () => setMode('rename'))}
      {item('Edit description', () => setMode('describe'))}
      <div className={homeStyles.menuSep} role="separator" />
      {item('Delete project', () => setMode('delete'), true)}
    </div>
  );
};

const EditDialog = ({
  project,
  focus,
  onClose,
  onSaved,
}: {
  project: Project;
  focus: 'rename' | 'describe';
  onClose: () => void;
  onSaved: (patch: { name: string; description: string }) => void;
}) => {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEscape(onClose);

  const save = async () => {
    const n = name.trim();
    if (!n) return setError('The project needs a name.');
    setBusy(true);
    setError('');
    try {
      const r = await updateProject(project.id, { name: n, description: description.trim() });
      onSaved({ name: r.name ?? n, description: r.description ?? description.trim() });
    } catch (e) {
      setError(e instanceof ApiError && e.status === 403 ? 'Only the project owner can change this.' : 'Changes could not be saved. Try again.');
      setBusy(false);
    }
  };

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pe-h"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id="pe-h" className={styles.title}>
          Edit project
        </h2>
        <label className={styles.field}>
          Name
          <input className={styles.input} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus={focus === 'rename'} />
        </label>
        <label className={styles.field}>
          Description
          <textarea className={styles.input} rows={3} maxLength={280} value={description} onChange={(e) => setDescription(e.target.value)} autoFocus={focus === 'describe'} />
          <span className={styles.counter}>{description.length}/280</span>
        </label>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.footerBar}>
          <button type="button" className={styles.secondary} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={styles.primary} disabled={busy}>
            {busy ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
};

const DeleteDialog = ({ project, onClose, onDeleted }: { project: Project; onClose: () => void; onDeleted: () => void }) => {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEscape(onClose);
  const ok = typed.trim() === project.name.trim();

  const remove = async () => {
    if (!ok) return;
    setBusy(true);
    setError('');
    try {
      await deleteProject(project.id);
      onDeleted();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 403 ? 'Only the project owner can delete it.' : 'The project could not be deleted. Try again.');
      setBusy(false);
    }
  };

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="pd-h"
        aria-describedby="pd-d"
        onSubmit={(e) => {
          e.preventDefault();
          void remove();
        }}
      >
        <h2 id="pd-h" className={styles.title}>
          Delete project
        </h2>
        <p id="pd-d" className={styles.muted}>
          This permanently deletes <strong>{project.name}</strong> with all its boards, history and files. It cannot be undone.
        </p>
        <label className={styles.field}>
          Type the project name to confirm
          <input className={styles.input} value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus autoComplete="off" />
        </label>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.footerBar}>
          <button type="button" className={styles.secondary} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={styles.danger} disabled={!ok || busy}>
            {busy ? 'Deleting...' : 'Delete project'}
          </button>
        </div>
      </form>
    </div>
  );
};
