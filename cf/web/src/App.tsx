import { useEffect, useState, type FormEvent } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { AuthProvider, authedFetch, devSignIn, initSupabase, useAuth } from './auth';
import { BoardWorkspace } from './board/components/BoardWorkspace';
import { Gelen } from './Gelen';
import { Gizlilik } from './Gizlilik';
import { Iletisim } from './Iletisim';

type Config = { devAuth: boolean; supabaseUrl: string | null; supabaseKey: string | null };

const field = { padding: 10, fontSize: 16 } as const;

const Login = () => {
  const [config, setConfig] = useState<Config | null | false>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  useEffect(() => {
    fetch('/api/config')
      .then((r) => r.json())
      .then((c: Config) => {
        if (c.supabaseUrl && c.supabaseKey) initSupabase(c.supabaseUrl, c.supabaseKey);
        setConfig(c);
      })
      .catch(() => setConfig(false));
  }, []);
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
    const { error: err } = await initSupabase(config.supabaseUrl, config.supabaseKey).auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + '/pano' } });
    if (err) setError(err.message);
  };
  const supa = config && config.supabaseUrl && config.supabaseKey;
  return (
    <main style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', fontFamily: 'var(--font-body, system-ui)' }}>
      <form onSubmit={supa ? submitSupabase : submitDev} style={{ display: 'grid', gap: 12, width: 280 }}>
        <h1 style={{ margin: 0 }}>Pano</h1>
        {supa ? (
          <>
            <input aria-label="E-posta" type="email" placeholder="E-posta" value={email} onChange={(e) => setEmail(e.target.value)} style={field} required autoFocus />
            <input aria-label="Şifre" type="password" placeholder="Şifre" value={password} onChange={(e) => setPassword(e.target.value)} style={field} minLength={6} required />
            <button type="submit" style={field}>
              {mode === 'in' ? 'Giriş yap' : 'Kayıt ol'}
            </button>
            <button type="button" style={field} onClick={google}>
              Google ile devam et
            </button>
            <button type="button" onClick={() => setMode(mode === 'in' ? 'up' : 'in')} style={{ background: 'none', border: 0, cursor: 'pointer', textDecoration: 'underline' }}>
              {mode === 'in' ? 'Hesabın yok mu? Kayıt ol' : 'Hesabın var mı? Giriş yap'}
            </button>
          </>
        ) : config && config.devAuth ? (
          <>
            <input aria-label="Adın" placeholder="Adın" value={name} onChange={(e) => setName(e.target.value)} style={field} autoFocus />
            <button type="submit" style={field}>
              Gir (yerel deneme)
            </button>
          </>
        ) : (
          <p>{config === null ? 'Yükleniyor...' : 'Giriş henüz yapılandırılmadı.'}</p>
        )}
        {info && <p role="status">{info}</p>}
        {error && <p role="alert">{error}</p>}
        <div style={{ display: 'flex', justifyContent: 'center', gap: 16, fontSize: 13 }}>
          <Link to="/gizlilik" style={{ color: 'var(--color-muted)' }}>
            Gizlilik
          </Link>
          <Link to="/iletisim" style={{ color: 'var(--color-muted)' }}>
            İletişim
          </Link>
        </div>
      </form>
    </main>
  );
};

/** Davet bağlantısı: kabul et, sonra projeye git. Token adres çubuğunda kalmasın diye replace ile gidilir. */
const Join = () => {
  const { token } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    authedFetch(`/api/invites/${encodeURIComponent(token ?? '')}/accept`, { method: 'POST' })
      .then(async (res) => {
        if (!live) return;
        if (res.ok) {
          const r = (await res.json()) as { projectId: string };
          navigate(`/pano/${r.projectId}`, { replace: true });
        } else if (res.status === 410) setError('Bu davet bağlantısının süresi dolmuş, iptal edilmiş ya da hakkı bitmiş.');
        else if (res.status === 404) setError('Bu davet bağlantısı geçersiz.');
        else if (res.status === 429) setError('Çok hızlı gidiyorsun. Birkaç saniye bekleyip tekrar dene.');
        else setError('Davet kabul edilemedi.');
      })
      .catch(() => live && setError('Davet kabul edilemedi.'));
    return () => {
      live = false;
    };
  }, [token, navigate]);
  return (
    <main style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', fontFamily: 'var(--font-body, system-ui)' }}>
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <Link to="/pano">Panoma git</Link>
        </div>
      ) : (
        <p>Davet kabul ediliyor...</p>
      )}
    </main>
  );
};

const Board = () => {
  const { id } = useParams();
  const [query] = useSearchParams();
  const branch = query.get('dal') ?? 'main';
  return <BoardWorkspace key={`${id ?? 'root'}:${branch}`} boardId={id} branch={branch} />;
};

const Gate = () => {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Login />;
  return (
    <Routes>
      <Route path="/join/:token" element={<Join />} />
      <Route path="/pano" element={<Board />} />
      <Route path="/pano/:id" element={<Board />} />
      <Route path="*" element={<Navigate to="/pano" replace />} />
    </Routes>
  );
};

/** Sunucu 429 (istek sınırı) verince kısa süre görünen uyarı. */
const LimitNotice = () => {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let timer = 0;
    const on = () => {
      setShown(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setShown(false), 6000);
    };
    window.addEventListener('pano-limit', on);
    return () => {
      window.removeEventListener('pano-limit', on);
      window.clearTimeout(timer);
    };
  }, []);
  if (!shown) return null;
  return (
    <div
      role="status"
      style={{ position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 1000, padding: '10px 16px', borderRadius: 12, background: 'var(--color-ink)', color: 'var(--color-on-dark)', fontFamily: 'var(--font-sans)', fontSize: 14 }}
    >
      Çok hızlı gidiyorsun. Birkaç saniye bekleyip tekrar dene.
    </div>
  );
};

export const App = () => (
  <BrowserRouter>
    <LimitNotice />
    <Routes>
      <Route path="/gizlilik" element={<Gizlilik />} />
      <Route path="/iletisim" element={<Iletisim />} />
      <Route path="/gelen" element={<Gelen />} />
      <Route
        path="*"
        element={
          <AuthProvider>
            <Gate />
          </AuthProvider>
        }
      />
    </Routes>
  </BrowserRouter>
);
