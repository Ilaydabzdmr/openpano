import { useEffect, useState } from 'react';

import { ApiError, requestJoin } from './api';
import styles from './Project.module.css';

export const JoinRequestDialog = ({ projectId, onDone, onClose }: { projectId: string; onDone: (status: 'pending') => void; onClose: () => void }) => {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const send = async () => {
    setBusy(true);
    setError('');
    try {
      await requestJoin(projectId, note.trim());
      onDone('pending');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === 'pending') onDone('pending');
      else if (e instanceof ApiError && e.status === 409 && e.code === 'member') window.location.reload();
      else if (e instanceof ApiError && e.status === 409) setError('You cannot send another request.');
      else if (!(e instanceof ApiError && e.status === 429)) setError('The request could not be sent. Try again.');
      setBusy(false);
    }
  };

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="jr-h">
        <h2 id="jr-h" className={styles.title}>
          Request to join
        </h2>
        <p className={styles.muted}>The request goes to the project owner and maintainers. If approved, they choose your role.</p>
        <label className={styles.field}>
          Note (optional)
          <textarea className={styles.input} rows={3} maxLength={200} placeholder="Introduce yourself briefly (optional)" value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
          <span className={styles.counter}>{note.length}/200</span>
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
          <button type="button" className={styles.primary} onClick={() => void send()} disabled={busy}>
            {busy ? 'Sending...' : 'Send request'}
          </button>
        </div>
      </div>
    </div>
  );
};
