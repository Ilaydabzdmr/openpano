// Accounts: the page talks to /api/auth with a session cookie. State-changing calls
// carry the CSRF token the server gave us in /api/auth/me.
import { httpBase } from './config';

export type Account = { id: string; username: string; admin: boolean };
export type Me = { user: Account | null; csrf: string; openRegistration: boolean; setup: boolean };
export type Members = { owner: string; members: string[] };

let csrf = '';

/** Sends one request with the cookie and, for writes, the CSRF header. Throws Error with the server's reason. */
export const api = async <T>(path: string, method = 'GET', body?: unknown, doFetch: typeof fetch = fetch): Promise<T> => {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
  const res = await doFetch(`${httpBase()}${path}`, { method, headers, credentials: 'include', body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `request failed (${res.status})`);
  return data;
};

/** Header for uploads (the blob endpoint checks the same token). */
export const csrfHeader = (): Record<string, string> => (csrf ? { 'X-CSRF-Token': csrf } : {});

export const loadMe = async (): Promise<Me> => {
  const me = await api<Me>('/api/auth/me');
  csrf = me.csrf ?? '';
  return me;
};

const enter = async (path: string, username: string, password: string): Promise<Me> => {
  await api(path, 'POST', { username, password });
  return loadMe();
};
export const login = (u: string, p: string) => enter('/api/auth/login', u, p);
export const register = (u: string, p: string) => enter('/api/auth/register', u, p);
export const logout = async (): Promise<void> => {
  await api('/api/auth/logout', 'POST', {});
  csrf = '';
};

export const loadMembers = (board: string) => api<Members>(`/api/boards/${encodeURIComponent(board)}/members`);
export const saveMembers = (board: string, members: string[], owner = '') =>
  api<Members>(`/api/boards/${encodeURIComponent(board)}/members`, 'PUT', { members, owner });
