import { useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { AuthProvider, authedFetch, useAuth } from './auth';
import { BoardWorkspace } from './board/components/BoardWorkspace';
import { Gelen } from './Gelen';
import { Gizlilik } from './Gizlilik';
import { Iletisim } from './Iletisim';
import { loginUrl } from './home/api';
import { Home } from './home/Home';
import { Login } from './home/Login';
import { NewProject } from './home/NewProject';
import { Profile } from './home/Profile';
import { ProposalPage } from './home/ProposalPage';
import { ProjectPage } from './home/ProjectPage';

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
    <main style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', fontFamily: 'var(--font-sans)' }}>
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <Link to="/">Ana sayfaya git</Link>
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

/** Girişsiz de açılanlar: ana sayfa, proje sayfası, açık projenin panosu (salt okunur). Yazma eylemleri girişe yollar. */
const NeedLogin = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const here = useLocation();
  return user ? children : <Navigate to={loginUrl(here.pathname + here.search)} replace />;
};

const Gate = () => {
  const { loading } = useAuth();
  if (loading) return null;
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/giris" element={<Login />} />
      <Route path="/p/:id" element={<ProjectPage />} />
      <Route path="/p/:id/oneri/:n" element={<ProposalPage />} />
      <Route
        path="/profil"
        element={
          <NeedLogin>
            <Profile />
          </NeedLogin>
        }
      />
      <Route
        path="/yeni"
        element={
          <NeedLogin>
            <NewProject />
          </NeedLogin>
        }
      />
      <Route
        path="/join/:token"
        element={
          <NeedLogin>
            <Join />
          </NeedLogin>
        }
      />
      <Route
        path="/pano"
        element={
          <NeedLogin>
            <Board />
          </NeedLogin>
        }
      />
      <Route path="/pano/:id" element={<Board />} />
      <Route path="*" element={<Navigate to="/" replace />} />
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
      style={{ position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 1000, padding: '10px 16px', borderRadius: 12, background: 'var(--text)', color: 'var(--on-accent)', fontFamily: 'var(--font-sans)', fontSize: 14 }}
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
