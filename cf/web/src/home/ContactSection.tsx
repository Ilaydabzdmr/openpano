import { useState, type FormEvent } from 'react';

import { authedFetch, useAuth } from '../auth';
import { copy } from './copy';
import styles from './ContactSection.module.css';

const MAX = 2000;
const c = copy.contact;

/** Inline contact form on the home page. Same endpoint, limits and honeypot as /contact. */
export const ContactSection = () => {
  const { user } = useAuth();
  const [typed, setTyped] = useState('');
  const [message, setMessage] = useState('');
  const [trap, setTrap] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const [error, setError] = useState('');
  const locked = !!user?.email;
  const email = locked ? user!.email! : typed;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError(c.badEmail);
    if (!message.trim()) return setError(c.noMessage);
    setState('sending');
    const res = await authedFetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '', email: email.trim(), subject: 'genel', message, website: trap }),
    }).catch(() => null);
    if (res?.ok) {
      setMessage('');
      return setState('done');
    }
    setState('idle');
    // 429 is announced by the global limit notice; keep the form text for the other failures.
    if (res?.status !== 429) setError(c.failed);
  };

  return (
    <section id="contact" className={styles.section} aria-labelledby="contact-h">
      <div className={`${styles.wrap} ${styles.grid}`}>
        <div>
          <div className={styles.label}>{c.label}</div>
          <h2 id="contact-h" className={styles.h2}>
            {c.title}
          </h2>
          <p className={styles.text}>{c.text}</p>
        </div>
        <form className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
          <label>
            {c.email}
            <input type="email" value={email} onChange={(e) => setTyped(e.target.value)} readOnly={locked} autoComplete="email" placeholder={c.emailPlaceholder} />
          </label>
          <label>
            {c.message}
            <textarea value={message} onChange={(e) => setMessage(e.target.value)} maxLength={MAX} placeholder={c.messagePlaceholder} />
          </label>
          <span className={styles.count}>
            {message.length} / {MAX}
          </span>
          <input className={styles.trap} type="text" name="website" value={trap} onChange={(e) => setTrap(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden="true" />
          <button type="submit" className={styles.send} disabled={state === 'sending'}>
            {state === 'sending' ? c.sending : c.send}
          </button>
          <p role="status" className={styles.ok}>
            {state === 'done' ? c.done : ''}
          </p>
          {error ? (
            <p role="alert" className={styles.err}>
              {error}
            </p>
          ) : null}
          <p className={styles.note}>{c.note}</p>
        </form>
      </div>
    </section>
  );
};
