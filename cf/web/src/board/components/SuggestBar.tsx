import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { authedFetch } from '../../auth';
import styles from './Board.module.css';

type Props = { boardId: string; projectId: string; branch: string; mode: 'start' | 'send' | 'top' };

const post = async (path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: Record<string, any> | null }> => {
  const res = await authedFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { ok: res.ok, status: res.status, data: (await res.json().catch(() => null)) as Record<string, any> | null };
};

/**
 * Açık projede üye olmayan ziyaretçinin öneri akışı. `start`: ana panoda "Suggest changes" (kendi dalına geçirir).
 * `send`: öneri dalında başlık + "Send for review" (sahibe öneri açar ve bildirim gider).
 */
export const SuggestBar = ({ boardId, projectId, branch, mode }: Props) => {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const [rework, setRework] = useState<{ by: string; note: string } | null>(null);
  useEffect(() => {
    if (mode !== 'send') return;
    let live = true;
    void authedFetch(`/api/p/${encodeURIComponent(projectId)}/suggestions`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { rework?: { by: string; note: string } | null } | null) => live && setRework(d?.rework ?? null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [mode, projectId, branch]);

  const start = async () => {
    setBusy(true);
    const r = await post(`/api/boards/${encodeURIComponent(boardId)}/suggest`);
    setBusy(false);
    if (r.ok && r.data?.branch) navigate(`/pano/${boardId}?dal=${encodeURIComponent(String(r.data.branch))}`);
    else setMsg(String(r.data?.error ?? 'Could not start a suggestion.'));
  };

  const send = async () => {
    setBusy(true);
    const r = await post(`/api/p/${encodeURIComponent(projectId)}/suggestions`, { title: title.trim() || 'Suggested changes' });
    setBusy(false);
    if (r.ok) {
      // Başarı: kısa süre "tamamlandı" göster, sonra şerit kapanır ve normal panoya dönülür (Back to board ile aynı).
      setMsg(null);
      setSent(true);
      timer.current = setTimeout(() => navigate(`/pano/${boardId}`), 1800);
    } else setMsg(r.data?.code === 'up_to_date' ? 'Change something first, then send it.' : String(r.data?.error ?? 'Could not send.'));
  };

  if (mode === 'top') {
    return (
      <>
        <button type="button" className={styles.historyPrimary} disabled={busy} onClick={start} title="Start your own suggestion branch">
          Suggest changes
        </button>
        {msg ? <span role="alert">{msg}</span> : null}
      </>
    );
  }
  if (mode === 'start') {
    return (
      <p className={styles.historyNote} role="status" style={{ position: 'fixed', left: 12, bottom: 12, zIndex: 20 }}>
        You can only read this board. Want to change something?{' '}
        <button type="button" className={styles.textButton} disabled={busy} onClick={start}>
          Suggest changes
        </button>
        {msg ? <span role="alert"> {msg}</span> : null}
      </p>
    );
  }
  if (sent) {
    return (
      <div className={styles.branchBanner} role="status" aria-label="Suggestion">
        <span>
          <strong>Sent for review.</strong> The owner will review your suggestion.
        </span>
      </div>
    );
  }
  return (
    <>
    {rework ? (
      <aside className={styles.reworkCard} data-testid="rework-note" aria-label="Requested changes">
        <span className={styles.reworkTag}>Changes requested</span>
        <p className={styles.reworkBy}>{rework.by} sent this back to you</p>
        <blockquote className={styles.reworkQuote}>{rework.note}</blockquote>
        <p className={styles.reworkNext}>Edit the board below, then send it for review again.</p>
      </aside>
    ) : null}
    <div className={styles.branchBanner} role="status" aria-label="Suggestion">
      <span>
        You are suggesting changes on <strong>{branch}</strong>. Main stays as it is until the owner approves.
      </span>
      <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input aria-label="Suggestion title" placeholder="Title (what did you change)" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        <button type="button" className={styles.historyPrimary} disabled={busy} onClick={send}>
          Send for review
        </button>
        <button type="button" className={styles.textButton} onClick={() => navigate(`/pano/${boardId}`)}>
          Back to board
        </button>
        {msg ? <span role="alert">{msg}</span> : null}
      </span>
    </div>
    </>
  );
};
