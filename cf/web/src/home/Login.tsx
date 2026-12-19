import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';

import { devSignIn, initSupabase, useAuth } from '../auth';
import { safeNext } from './api';
import styles from './Login.module.css';

type Config = { devAuth: boolean; supabaseUrl: string | null; supabaseKey: string | null };

/** `/giris`: giriş yapınca `?sonra=` yoluna döner (yoksa ana sayfa). */
export const Login = () => {
  const { user } = useAuth();
  const [query] = useSearchParams();
  const next = safeNext(query.get('sonra'));
  const [config, setConfig] = useState<Config | null | false>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  useEffect(() => {
    document.title = 'Giriş · openpano';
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
      else if (!data.session) setInfo('Kayıt alındı. E-postana gelen bağlantıyla onayla, sonra giriş yap.');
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
            <input className={styles.field} aria-label="E-posta" type="email" placeholder="E-posta" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
            <input className={styles.field} aria-label="Şifre" type="password" placeholder="Şifre" value={password} onChange={(e) => setPassword(e.target.value)} minLength={6} required />
            <button type="submit" className={styles.button}>
              {mode === 'in' ? 'Giriş yap' : 'Kayıt ol'}
            </button>
            <button type="button" className={styles.button} onClick={google}>
              Google ile devam et
            </button>
            <button type="button" className={styles.text} onClick={() => setMode(mode === 'in' ? 'up' : 'in')}>
              {mode === 'in' ? 'Hesabın yok mu? Kayıt ol' : 'Hesabın var mı? Giriş yap'}
            </button>
          </>
        ) : config && config.devAuth ? (
          <>
            <input className={styles.field} aria-label="Adın" placeholder="Adın" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            <button type="submit" className={styles.button}>
              Gir (yerel deneme)
            </button>
          </>
        ) : (
          <p>{config === null ? 'Yükleniyor...' : 'Giriş henüz yapılandırılmadı.'}</p>
        )}
        {info && <p role="status">{info}</p>}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <div className={styles.links}>
          <Link to="/">Ana sayfa</Link>
          <Link to="/gizlilik">Gizlilik</Link>
          <Link to="/iletisim">İletişim</Link>
        </div>
      </form>
    </main>
  );
};
