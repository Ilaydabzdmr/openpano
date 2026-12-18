import { vi } from 'vitest';
vi.stubGlobal('location', { hostname: 'localhost', protocol: 'http:', host: 'localhost' });
import { describe, expect, it } from 'vitest';
import { api, csrfHeader, loadMe } from './auth';

const json = (status: number, body: unknown): typeof fetch => async () => new Response(JSON.stringify(body), { status });

describe('auth api', () => {
  it('keeps the CSRF token from /me and sends it on writes only', async () => {
    const seen: Array<{ method?: string; csrf: string | null; creds?: string }> = [];
    const f: typeof fetch = async (url, init) => {
      seen.push({ method: init?.method, csrf: new Headers(init?.headers).get('X-CSRF-Token'), creds: init?.credentials });
      return new Response(JSON.stringify(String(url).endsWith('/me') ? { user: null, csrf: 'tok', openRegistration: false, setup: true } : {}), { status: 200 });
    };
    const me = await api('/api/auth/me', 'GET', undefined, f);
    expect(me).toBeTruthy();
    // loadMe uses the global fetch; emulate it by calling through a patched global
    const old = globalThis.fetch;
    globalThis.fetch = f;
    try {
      await loadMe();
      expect(csrfHeader()).toEqual({ 'X-CSRF-Token': 'tok' });
      await api('/api/auth/logout', 'POST', {}, f);
    } finally {
      globalThis.fetch = old;
    }
    expect(seen.at(-1)).toEqual({ method: 'POST', csrf: 'tok', creds: 'include' });
    expect(seen[0].csrf).toBeNull();
  });

  it('throws the reason the server gives', async () => {
    await expect(api('/x', 'POST', {}, json(429, { error: 'too many attempts' }))).rejects.toThrow('too many attempts');
    await expect(api('/x', 'GET', undefined, json(500, 'nope'))).rejects.toThrow('request failed (500)');
  });
});
