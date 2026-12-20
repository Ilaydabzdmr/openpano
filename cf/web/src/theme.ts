// Tema ve vurgu rengi: <html data-theme> (çözülmüş tema) ve <html data-accent>. Tek yazan burası.
// Tercih hesapta durur (GET/PUT /api/me/prefs); ilk boyamada titreme olmasın diye localStorage'da da önbelleklenir
// ve index.html'deki satır içi betik CSS'ten önce aynı anahtarı okur.

import { useCallback, useEffect, useState } from 'react';

import { DEFAULT_PREFS, parsePrefs, type Accent, type Prefs, type Theme } from '../../shared/prefs';
import { authedFetch, useAuth } from './auth';

export type { Accent, Prefs, Theme };

/** index.html'deki betik de bu anahtarı okur; değiştirirsen ikisini birlikte değiştir. */
export const PREFS_KEY = 'pano.prefs';

export const THEME_LABELS: Record<Theme, string> = { dark: 'Koyu', light: 'Açık', system: 'Sistem' };
export const ACCENT_LABELS: Record<Accent, { name: string; swatch: string }> = {
  lime: { name: 'Asit yeşil', swatch: '#C5F04A' },
  cyan: { name: 'Camgöbeği', swatch: '#22D3EE' },
  violet: { name: 'Elektrik mor', swatch: '#B18CFF' },
  pink: { name: 'Sıcak pembe', swatch: '#FF5DA8' },
  orange: { name: 'Turuncu', swatch: '#FF9A3C' },
  ice: { name: 'Buz mavisi', swatch: '#8FC8FF' },
};

const dark = () => window.matchMedia('(prefers-color-scheme: dark)');

export const readCached = (): Prefs => {
  try {
    return parsePrefs(JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null')) ?? DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
};

const meta = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');

/** Tercihi <html>'e yazar. `animate` açıksa geçiş kısa süre yumuşatılır. */
export const applyPrefs = (p: Prefs, animate = false) => {
  const root = document.documentElement;
  const resolved = p.theme === 'system' ? (dark().matches ? 'dark' : 'light') : p.theme;
  if (animate) {
    root.classList.add('theming');
    window.setTimeout(() => root.classList.remove('theming'), 320);
  }
  root.dataset.theme = resolved;
  root.dataset.accent = p.accent;
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (bg) meta()?.setAttribute('content', bg);
};

let current: Prefs = readCached();
const listeners = new Set<(p: Prefs) => void>();
const set = (p: Prefs, animate: boolean) => {
  current = p;
  localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  applyPrefs(p, animate);
  listeners.forEach((l) => l(p));
};

/** Uygulama açılışında bir kez: önbelleği uygula ve "Sistem" iken işletim sistemi değişimini izle. */
export const initTheme = () => {
  applyPrefs(current);
  dark().addEventListener('change', () => current.theme === 'system' && applyPrefs(current, true));
};

/** Profil > Görünüm için: mevcut tercih ve kaydeden işlev. Giriş yapılmışsa hesaptan çeker, değişimi hesaba yazar. */
export const usePrefs = () => {
  const { user } = useAuth();
  const [prefs, setPrefs] = useState<Prefs>(current);
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  useEffect(() => {
    listeners.add(setPrefs);
    return () => void listeners.delete(setPrefs);
  }, []);
  const uid = user?.id;
  useEffect(() => {
    if (!uid) return;
    let live = true;
    authedFetch('/api/me/prefs')
      .then(async (r) => (r.ok ? parsePrefs(await r.json()) : null))
      .then((p) => live && p && set(p, false))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [uid]);
  const update = useCallback(
    async (patch: Partial<Prefs>) => {
      set({ ...current, ...patch }, true);
      if (!uid) return;
      setSaved('saving');
      const res = await authedFetch('/api/me/prefs', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(current) }).catch(() => null);
      setSaved(res?.ok ? 'saved' : 'error');
    },
    [uid],
  );
  return { prefs, update, saved };
};
