import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';

import { devSignIn, initSupabase, useAuth } from '../auth';
import { safeNext } from './api';
import styles from './Login.module.css';

type Config = { devAuth: boolean; supabaseUrl: string | null; supabaseKey: string | null };

/** `/giris`: after login returns to the `?sonra=` path (home if missing). `?kayit` opens sign-up. */
export const Login = () => {
  const { user } = useAuth();
  const [query] = useSearchParams();
  const next = safeNext(query.get('sonra'));
  const [config, setConfig] = useState<Config | null | false>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'in' | 'up'>(query.has('kayit') ? 'up' : 'in');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  useEffect(() => {
    document.title = 'Log in · openpano';
    fetch('/api/config')
      .then((r) => r.json())
      .then((c: Config) => {
        if (c.supabaseUrl && c.supabaseKey) initSupabase(c.supabaseUrl, c.supabaseKey);
        setConfig(c);
      })
      .catch(() => setConfig(false));
  }, []);
  if (user) return <Navigate to={next} replace />;

  const submitDev = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    devSignIn(name.trim()).catch((err: Error) => setError(err.message));
  };
  const submitSupabase = async (e: FormEvent) => {
    e.preventDefault();
    if (!config || !config.supabaseUrl || !config.supabaseKey) return;
    setError('');
    setInfo('');
    const { auth } = initSupabase(config.supabaseUrl, config.supabaseKey);
    if (mode === 'up') {
      const { data, error: err } = await auth.signUp({ email, password });
      if (err) setError(err.message);
      else if (!data.session) setInfo('Sign-up received. Confirm with the link sent to your email, then log in.');
    } else {
      const { error: err } = await auth.signInWithPassword({ email, password });
      if (err) setError(err.message);
    }
  };
  const google = async () => {
    if (!config || !config.supabaseUrl || !config.supabaseKey) return;
    const { error: err } = await initSupabase(config.supabaseUrl, config.supabaseKey).auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + next } });
    if (err) setError(err.message);
  };
  const supa = config && config.supabaseUrl && config.supabaseKey;
  return (
    <main className={styles.page}>
      <form onSubmit={supa ? submitSupabase : submitDev} className={styles.form}>
        <h1 className={styles.brand}>openpano</h1>
        {supa ? (
          <>
            <input className={styles.field} aria-label="Email" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
            <input className={styles.field} aria-label="Password" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={6} required />
            <button type="submit" className={styles.button}>
              {mode === 'in' ? 'Log in' : 'Sign up'}
            </button>
            <button type="button" className={styles.button} onClick={google}>
              Continue with Google
            </button>
            <button type="button" className={styles.text} onClick={() => setMode(mode === 'in' ? 'up' : 'in')}>
              {mode === 'in' ? 'No account yet? Sign up' : 'Already have an account? Log in'}
            </button>
          </>
        ) : config && config.devAuth ? (
          <>
            <input className={styles.field} aria-label="Your name" placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            <button type="submit" className={styles.button}>
              Enter (local dev)
            </button>
          </>
        ) : (
          <p>{config === null ? 'Loading...' : 'Login is not configured yet.'}</p>
        )}
        {info && <p role="status">{info}</p>}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <div className={styles.links}>
          <Link to="/">Home</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/contact">Contact</Link>
        </div>
      </form>
    </main>
  );
};
