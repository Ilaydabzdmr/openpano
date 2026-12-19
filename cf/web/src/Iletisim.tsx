import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { authedFetch, getToken } from './auth';
import styles from './Gizlilik.module.css';
import form from './Iletisim.module.css';

const MAX = 2000;
const SUBJECTS = [
  ['genel', 'Genel'],
  ['silme', 'Hesap ve veri silme'],
  ['hata', 'Hata bildirimi'],
] as const;

/** Herkese açık iletişim sayfası (/iletisim): girişsiz görünür; giriş varsa e-posta önceden dolar. */
export const Iletisim = () => {
  const [query] = useSearchParams();
  const first = query.get('konu');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [subject, setSubject] = useState<string>(SUBJECTS.some(([k]) => k === first) ? (first as string) : 'genel');
  const [message, setMessage] = useState('');
  const [trap, setTrap] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!getToken()) return;
    authedFetch('/api/me')
      .then((r) => (r.ok ? (r.json() as Promise<{ email: string | null }>) : null))
      .then((me) => me?.email && setEmail((cur) => cur || me.email!))
      .catch(() => undefined);
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setState('sending');
    const res = await authedFetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, subject, message, website: trap }),
    }).catch(() => null);
    if (res?.ok) return setState('done');
    setState('idle');
    setError(res?.status === 429 ? 'Çok hızlı gönderdin. Bir dakika bekleyip tekrar dene.' : 'Mesaj gönderilemedi. Alanları kontrol edip tekrar dene.');
  };

  return (
    <main className={styles.page}>
      <article className={styles.card}>
        <Link className={styles.back} to="/pano">
          ← Pano
        </Link>
        <h1>İletişim</h1>
        {state === 'done' ? (
          <p role="status">Mesajın iletildi. Verdiğin e-posta adresine yanıt vereceğim.</p>
        ) : (
          <form className={form.form} onSubmit={submit}>
            <label>
              Adın (isteğe bağlı)
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" />
            </label>
            <label>
              Yanıt için e-posta
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} required autoComplete="email" />
            </label>
            <label>
              Konu
              <select value={subject} onChange={(e) => setSubject(e.target.value)}>
                {SUBJECTS.map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Mesaj
              <textarea value={message} onChange={(e) => setMessage(e.target.value)} maxLength={MAX} required />
              <span className={form.count}>
                {message.length} / {MAX}
              </span>
            </label>
            <div className={form.trap} aria-hidden="true">
              <label>
                Web sitesi
                <input value={trap} onChange={(e) => setTrap(e.target.value)} tabIndex={-1} autoComplete="off" />
              </label>
            </div>
            {error && (
              <p className={form.error} role="alert">
                {error}
              </p>
            )}
            <button className={form.send} type="submit" disabled={state === 'sending'}>
              {state === 'sending' ? 'Gönderiliyor…' : 'Gönder'}
            </button>
          </form>
        )}
      </article>
    </main>
  );
};
