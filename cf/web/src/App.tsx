import { useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { AuthProvider, authedFetch, useAuth } from './auth';
import { BoardWorkspace } from './board/components/BoardWorkspace';
import { Inbox } from './Inbox';
import { Privacy } from './Privacy';
import { Contact } from './Contact';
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
        } else if (res.status === 410) setError('This invite link has expired, was revoked, or has no uses left.');
        else if (res.status === 404) setError('This invite link is not valid.');
        else if (res.status === 429) setError('You are going too fast. Wait a few seconds and try again.');
        else setError('The invite could not be accepted.');
      })
      .catch(() => live && setError('The invite could not be accepted.'));
    return () => {
      live = false;
    };
  }, [token, navigate]);
  return (
    <main style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', fontFamily: 'var(--font-sans)' }}>
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <Link to="/">Go to the home page</Link>
        </div>
      ) : (
        <p>Accepting invite...</p>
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
      <Route path="/profil" element={<Navigate to="/profile" replace />} />
      <Route path="/giris" element={<Login />} />
      <Route path="/p/:id" element={<ProjectPage />} />
      <Route path="/p/:id/oneri/:n" element={<ProposalPage />} />
      <Route
        path="/profile"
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

/** Old Turkish paths keep working: redirect and keep the query string. */
const RedirectKeepQuery = ({ to }: { to: string }) => {
  const here = useLocation();
  return <Navigate to={to + here.search} replace />;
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
      You are going too fast. Wait a few seconds and try again.
    </div>
  );
};

export const App = () => (
  <BrowserRouter>
    <LimitNotice />
    <Routes>
      <Route path="/gizlilik" element={<Navigate to="/privacy" replace />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/iletisim" element={<RedirectKeepQuery to="/contact" />} />
      <Route path="/contact" element={<Contact />} />
      <Route path="/gelen" element={<Navigate to="/inbox" replace />} />
      <Route path="/inbox" element={<Inbox />} />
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
