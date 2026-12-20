import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { authedFetch, getToken } from './auth';
import styles from './Privacy.module.css';
import form from './Contact.module.css';

type Row = { id: number; at: number; name: string; email: string; subject: string; message: string; userId: string | null; read: boolean };
const LABEL: Record<string, string> = { genel: 'General', silme: 'Account and data deletion', hata: 'Bug report' };

/** Inbox (/inbox): owner only; for anyone else the page behaves as if it does not exist. */
export const Inbox = () => {
  const [rows, setRows] = useState<Row[] | null | false>(null);
  const load = useCallback(async () => {
    if (!getToken()) return setRows(false);
    const res = await authedFetch('/api/contact').catch(() => null);
    setRows(res?.ok ? ((await res.json()) as Row[]) : false);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (r: Row) => {
    await authedFetch(`/api/contact/${r.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ read: !r.read }) });
    void load();
  };
  const remove = async (r: Row) => {
    if (!confirm('Delete this message permanently?')) return;
    await authedFetch(`/api/contact/${r.id}`, { method: 'DELETE' });
    void load();
  };

  return (
    <main className={styles.page}>
      <article className={styles.card}>
        <Link className={styles.back} to="/">
          ← Home
        </Link>
        <h1>Inbox</h1>
        {rows === null ? <p>Loading…</p> : rows === false ? <p>Page not found.</p> : rows.length === 0 ? <p>No messages.</p> : null}
        {rows &&
          rows.map((r) => (
            <section key={r.id} className={`${form.mail} ${r.read ? '' : form.unread}`}>
              <div className={form.meta}>
                {new Date(r.at).toLocaleString('en-US')} · {LABEL[r.subject] ?? r.subject} · {r.name || 'No name'} · <a href={`mailto:${r.email}`}>{r.email}</a>
                {r.userId ? ' · member' : ''}
              </div>
              <p className={form.body}>{r.message}</p>
              <div className={form.actions}>
                <button type="button" onClick={() => void toggle(r)}>
                  {r.read ? 'Mark unread' : 'Mark read'}
                </button>
                <button type="button" className={form.danger} onClick={() => void remove(r)}>
                  Delete
                </button>
              </div>
            </section>
          ))}
      </article>
    </main>
  );
};
