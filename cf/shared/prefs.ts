// Hesap tercihleri (Görünüm): tema ve vurgu rengi. Sunucu ve istemci aynı beyaz listeyi kullanır.

export const THEMES = ['dark', 'light', 'system'] as const;
export const ACCENTS = ['lime', 'cyan', 'violet', 'pink', 'orange', 'ice'] as const;

export type Theme = (typeof THEMES)[number];
export type Accent = (typeof ACCENTS)[number];
export type Prefs = { theme: Theme; accent: Accent };

export const DEFAULT_PREFS: Prefs = { theme: 'dark', accent: 'lime' };

/** Gövdeyi doğrular: yalnız bilinen iki alan, yalnız beyaz listedeki değerler. Eksik alan mevcut değerde kalır. */
export const parsePrefs = (body: unknown, current: Prefs = DEFAULT_PREFS): Prefs | null => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((k) => k !== 'theme' && k !== 'accent')) return null;
  const theme = b.theme === undefined ? current.theme : (THEMES as readonly unknown[]).includes(b.theme) ? (b.theme as Theme) : null;
  const accent = b.accent === undefined ? current.accent : (ACCENTS as readonly unknown[]).includes(b.accent) ? (b.accent as Accent) : null;
  return theme && accent ? { theme, accent } : null;
};
