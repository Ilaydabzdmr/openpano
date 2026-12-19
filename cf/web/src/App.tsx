import { useEffect, useState, type FormEvent } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useParams, useSearchParams } from 'react-router-dom';

import { AuthProvider, devSignIn, useAuth } from './auth';
import { BoardWorkspace } from './board/components/BoardWorkspace';

const Login = () => {
  const [devAuth, setDevAuth] = useState<boolean | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    fetch('/api/config')
      .then((r) => r.json())
      .then((c: { devAuth: boolean }) => setDevAuth(c.devAuth))
      .catch(() => setDevAuth(false));
  }, []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    devSignIn(name.trim()).catch((err: Error) => setError(err.message));
  };
  return (
    <main style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', fontFamily: 'var(--font-body, system-ui)' }}>
      <form onSubmit={submit} style={{ display: 'grid', gap: 12, width: 280 }}>
        <h1 style={{ margin: 0 }}>Pano</h1>
        {devAuth ? (
          <>
            <input aria-label="Adın" placeholder="Adın" value={name} onChange={(e) => setName(e.target.value)} style={{ padding: 10, fontSize: 16 }} autoFocus />
            <button type="submit" style={{ padding: 10, fontSize: 16 }}>
              Gir (yerel deneme)
            </button>
          </>
        ) : (
          <p>{devAuth === null ? 'Yükleniyor...' : 'Giriş henüz yapılandırılmadı.'}</p>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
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
      <Route path="/pano" element={<Board />} />
      <Route path="/pano/:id" element={<Board />} />
      <Route path="*" element={<Navigate to="/pano" replace />} />
    </Routes>
  );
};

export const App = () => (
  <BrowserRouter>
    <AuthProvider>
      <Gate />
    </AuthProvider>
  </BrowserRouter>
);
