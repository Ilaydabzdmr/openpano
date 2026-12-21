// Oturum: jeton localStorage'da (`pano.token`). Yerelde jetonu /api/dev/login verir (ad yaz, gir); canlıda
// Supabase Auth (e-posta + şifre, Google) jeton verir. supabase-js jetonu yeniler; yenilenen jeton aynı
// anahtara yazılır, böylece geri kalan kod (authedFetch, WebSocket) değişmez.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

const KEY = 'pano.token';

export type AuthUser = { id: string; name: string; email: string | null; avatarUrl?: string; owner?: boolean };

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
  if (res.status === 429) window.dispatchEvent(new Event('pano-limit'));
  return res;
};

let supabase: SupabaseClient | null = null;

/** Sunucunun verdiği Supabase ayarıyla istemciyi kurar (bir kez); oturum değişince jetonu aynalar. */
export const initSupabase = (url: string, key: string): SupabaseClient => {
  if (supabase) return supabase;
  supabase = createClient(url, key);
  supabase.auth.onAuthStateChange((_event, session) => {
    if (session) localStorage.setItem(KEY, session.access_token);
    else localStorage.removeItem(KEY);
    window.dispatchEvent(new Event('pano-auth'));
  });
  return supabase;
};

/** Google dönüşü (`#access_token=...`) ya da saklı Supabase oturumu var mı? Yoksa ilk çizim beklemez. */
const hasPendingSession = () =>
  /[#&](access_token|error)=/.test(location.hash) || Object.keys(localStorage).some((k) => /^sb-.+-auth-token$/.test(k));

/**
 * İstemciyi her sayfada kurar: OAuth dönüşü herhangi bir yola inebilir, jeton da her sayfada yenilenmeli.
 * getSession, URL'deki jetonun işlenmesini bekler.
 */
const restoreSession = async () => {
  const res = await fetch('/api/config');
  if (!res.ok) return;
  const c = (await res.json()) as { supabaseUrl: string | null; supabaseKey: string | null };
  if (c.supabaseUrl && c.supabaseKey) await initSupabase(c.supabaseUrl, c.supabaseKey).auth.getSession();
};

export const signOut = () => {
  void supabase?.auth.signOut();
  localStorage.removeItem(KEY);
  window.dispatchEvent(new Event('pano-auth'));
};

export const devSignIn = async (name: string) => {
  const res = await fetch('/api/dev/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
  if (!res.ok) throw new Error('Could not sign in');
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
    if (hasPendingSession()) void restoreSession().catch(() => {}).then(refresh);
    else void refresh();
    window.addEventListener('pano-auth', refresh);
    return () => window.removeEventListener('pano-auth', refresh);
  }, [refresh]);
  const value = useMemo(() => state, [state]);
  return createElement(AuthContext.Provider, { value }, children);
};

export const useAuth = () => useContext(AuthContext);
