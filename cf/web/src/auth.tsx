// Oturum: jeton localStorage'da. Yerelde jetonu /api/dev/login verir (ad yaz, gir); canlıda Supabase Auth
// aynı jeton biçimini verecek (M7 parça 3) ve yalnız `signIn` değişir.

import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

const KEY = 'pano.token';

export type AuthUser = { id: string; name: string; email: string | null; avatarUrl?: string };

export const getToken = () => localStorage.getItem(KEY);

/** Jetonla istek; 401'de oturumu düşürür. */
export const authedFetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(input, { ...init, headers });
  if (res.status === 401 && token) {
    localStorage.removeItem(KEY);
    window.dispatchEvent(new Event('pano-auth'));
  }
  return res;
};

export const signOut = () => {
  localStorage.removeItem(KEY);
  window.dispatchEvent(new Event('pano-auth'));
};

export const devSignIn = async (name: string) => {
  const res = await fetch('/api/dev/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
  if (!res.ok) throw new Error('Giriş yapılamadı');
  const { token } = (await res.json()) as { token: string };
  localStorage.setItem(KEY, token);
  window.dispatchEvent(new Event('pano-auth'));
};

type AuthState = { user: AuthUser | null; loading: boolean };
const AuthContext = createContext<AuthState>({ user: null, loading: true });

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [state, setState] = useState<AuthState>({ user: null, loading: true });
  const refresh = useCallback(async () => {
    if (!getToken()) return setState({ user: null, loading: false });
    const res = await authedFetch('/api/me').catch(() => null);
    setState({ user: res?.ok ? ((await res.json()) as AuthUser) : null, loading: false });
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener('pano-auth', refresh);
    return () => window.removeEventListener('pano-auth', refresh);
  }, [refresh]);
  const value = useMemo(() => state, [state]);
  return createElement(AuthContext.Provider, { value }, children);
};

export const useAuth = () => useContext(AuthContext);
