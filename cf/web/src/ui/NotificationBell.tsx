import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { authedFetch } from '../auth';
import { ago } from '../home/api';
import styles from './NotificationBell.module.css';

type Item = { id: number; at: number; actorName: string; boardId: string; boardTitle: string; text: string; read: boolean; branch?: string };
type Feed = { items: Item[]; unread: number; mail?: boolean };

const POLL_MS = 10_000;

/** Bell with an unread count. Opening the popover marks everything read. Used in the home and board headers. */
export const NotificationBell = () => {
  const [feed, setFeed] = useState<Feed>({ items: [], unread: 0 });
  const [open, setOpen] = useState(false);
  const [test, setTest] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const res = await authedFetch('/api/notifications').catch(() => null);
    if (res?.ok) setFeed((await res.json()) as Feed);
  }, []);

  useEffect(() => {
    void load();
    const tick = () => document.visibilityState === 'visible' && void load();
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);

  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open, close]);

  const toggle = async () => {
    if (open) return close();
    setOpen(true);
    await load(); // en yeni liste; okundu işareti sonra, böylece açılışta hangileri yeniydi görünür kalır
    await authedFetch('/api/notifications/read', { method: 'POST' }).catch(() => null);
    setFeed((f) => ({ ...f, unread: 0 }));
  };

  const removeOne = async (id: number) => {
    const res = await authedFetch(`/api/notifications/${id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) setFeed((f) => ({ ...f, items: f.items.filter((n) => n.id !== id) }));
    void load();
  };

  const clearAll = async () => {
    const res = await authedFetch('/api/notifications', { method: 'DELETE' }).catch(() => null);
    if (res?.ok) setFeed((f) => ({ ...f, items: [], unread: 0 }));
    void load();
  };

  const setMail = async (on: boolean) => {
    setFeed((f) => ({ ...f, mail: on }));
    const res = await authedFetch('/api/notifications/mail', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) }).catch(() => null);
    if (!res?.ok) setFeed((f) => ({ ...f, mail: !on }));
  };

  const sendTest = async () => {
    setTest('Sending…');
    const res = await authedFetch('/api/notifications/test-mail', { method: 'POST' }).catch(() => null);
    const body = res ? ((await res.json().catch(() => null)) as { result?: string; reason?: string } | null) : null;
    setTest(body?.result === 'sent' ? 'Sent. Check your inbox.' : body?.reason ? `Not sent: ${body.reason}.` : 'Could not send. Try again later.');
  };

  return (
    <div className={styles.root} ref={root}>
      <button
        ref={button}
        type="button"
        className={styles.bell}
        onClick={() => void toggle()}
        aria-label={feed.unread > 0 ? `Notifications, ${feed.unread} unread` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7.5 2 7.5H4S6 15 6 9z" />
          <path d="M10 20a2 2 0 0 0 4 0" />
        </svg>
        {feed.unread > 0 ? (
          <span className={styles.count} aria-hidden="true" data-testid="bell-count">
            {feed.unread > 9 ? '9+' : feed.unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className={styles.panel} role="dialog" aria-label="Notifications" tabIndex={-1} ref={panel}>
          <div className={styles.head}>
            <h2 className={styles.title}>Notifications</h2>
            {feed.items.length > 0 ? (
              <button type="button" className={styles.testBtn} onClick={() => void clearAll()} data-testid="bell-clear-all">
                Clear all
              </button>
            ) : null}
          </div>
          <div className={styles.mailRow}>
            <label className={styles.mailToggle}>
              <input type="checkbox" checked={feed.mail !== false} onChange={(e) => void setMail(e.target.checked)} />
              Email me these summaries
            </label>
            <button type="button" className={styles.testBtn} onClick={() => void sendTest()}>
              Send a test email
            </button>
          </div>
          {test ? (
            <p className={styles.testMsg} role="status">
              {test}
            </p>
          ) : null}
          {feed.items.length === 0 ? (
            <p className={styles.empty}>Nothing yet. When someone changes one of your boards, a summary shows up here.</p>
          ) : (
            <ul className={styles.list}>
              {feed.items.map((n) => (
                <li key={n.id} className={`${styles.item} ${n.read ? '' : styles.fresh}`}>
                  <p className={styles.text}>{n.text}</p>
                  <div className={styles.meta}>
                    <Link to={n.branch ? `/pano/${n.boardId}?dal=${encodeURIComponent(n.branch)}` : `/pano/${n.boardId}`} onClick={() => setOpen(false)}>
                      {n.branch ? 'Open suggestion' : 'Open board'}
                    </Link>
                    <span className={styles.when}>
                      {ago(n.at)}
                      <button type="button" className={styles.del} aria-label="Delete notification" onClick={() => void removeOne(n.id)} data-testid="bell-delete">
                        Delete
                      </button>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
};
