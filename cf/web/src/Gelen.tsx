import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { authedFetch, getToken } from './auth';
import styles from './Gizlilik.module.css';
import form from './Iletisim.module.css';

type Row = { id: number; at: number; name: string; email: string; subject: string; message: string; userId: string | null; read: boolean };
const LABEL: Record<string, string> = { genel: 'Genel', silme: 'Hesap ve veri silme', hata: 'Hata bildirimi' };

/** Gelen kutusu (/gelen): yalnız sahibe; başkası için sayfa yok gibi davranır. */
export const Gelen = () => {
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
    if (!confirm('Bu mesaj kalıcı olarak silinsin mi?')) return;
    await authedFetch(`/api/contact/${r.id}`, { method: 'DELETE' });
    void load();
  };

  return (
    <main className={styles.page}>
      <article className={styles.card}>
        <Link className={styles.back} to="/pano">
          ← Pano
        </Link>
        <h1>Gelen kutusu</h1>
        {rows === null ? <p>Yükleniyor…</p> : rows === false ? <p>Bu sayfa bulunamadı.</p> : rows.length === 0 ? <p>Mesaj yok.</p> : null}
        {rows &&
          rows.map((r) => (
            <section key={r.id} className={`${form.mail} ${r.read ? '' : form.unread}`}>
              <div className={form.meta}>
                {new Date(r.at).toLocaleString('tr-TR')} · {LABEL[r.subject] ?? r.subject} · {r.name || 'Ad yok'} · <a href={`mailto:${r.email}`}>{r.email}</a>
                {r.userId ? ' · üye' : ''}
              </div>
              <p className={form.body}>{r.message}</p>
              <div className={form.actions}>
                <button type="button" onClick={() => void toggle(r)}>
                  {r.read ? 'Okunmadı yap' : 'Okundu yap'}
                </button>
                <button type="button" className={form.danger} onClick={() => void remove(r)}>
                  Sil
                </button>
              </div>
            </section>
          ))}
      </article>
    </main>
  );
};
