import { authedFetch } from '../auth';

/* Ana sayfa ve proje sayfası için sunucu çağrıları (worker/home.ts, worker/projects.ts). */

export type Visibility = 'public' | 'private';
export type JoinStatus = 'none' | 'pending' | 'rejected' | 'blocked' | null;
export type Project = {
  id: string;
  name: string;
  description: string;
  visibility: Visibility;
  owner: { id: string; name: string };
  boardCount: number;
  updatedAt: number;
  myRole: string | null;
  joinStatus: JoinStatus;
};
export type ProjectDetail = Project & { boards: { id: string; title: string; updatedAt: number }[]; pendingRequests?: number };
export type Sort = 'updated' | 'boards' | 'name';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code?: string,
  ) {
    super(`Hata ${status}`);
  }
}

const send = async (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('Content-Type', 'application/json');
  const res = await authedFetch(path, { ...init, headers });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { code?: string } | null;
    throw new ApiError(res.status, body?.code);
  }
  return res;
};
const json = async <T,>(path: string, init?: RequestInit) => (await (await send(path, init)).json()) as T;

export const myProjects = async () => (await json<{ projects: Project[] }>('/api/projects?mine=1')).projects;

export const explore = (q: string, sort: Sort, cursor: string | null) => {
  const p = new URLSearchParams({ sort });
  if (q.trim()) p.set('q', q.trim());
  if (cursor) p.set('cursor', cursor);
  return json<{ projects: Project[]; nextCursor: string | null }>(`/api/explore?${p}`);
};

export const createProject = (body: { name: string; description: string; visibility: Visibility }) =>
  json<Project>('/api/projects', { method: 'POST', body: JSON.stringify(body) });

export const projectDetail = (id: string) => json<ProjectDetail>(`/api/p/${encodeURIComponent(id)}`);

export const requestJoin = (id: string, note: string) => send(`/api/p/${encodeURIComponent(id)}/join-requests`, { method: 'POST', body: JSON.stringify({ note }) });
export const withdrawJoin = (id: string) => send(`/api/p/${encodeURIComponent(id)}/join-requests/mine`, { method: 'DELETE' });

export const ago = (t: number) => {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'az önce';
  if (s < 3600) return `${Math.floor(s / 60)} dk önce`;
  if (s < 86400) return `${Math.floor(s / 3600)} saat önce`;
  return `${Math.floor(s / 86400)} gün önce`;
};

/** Giriş sonrası dönülecek yol: yalnız site içi (açık yönlendirme olmasın). */
export const safeNext = (v: string | null) => (v && v.startsWith('/') && !v.startsWith('//') ? v : '/');
export const loginUrl = (next: string) => `/giris?sonra=${encodeURIComponent(next)}`;
export const ROLE_LABEL: Record<string, string> = { owner: 'Sahip', maintainer: 'Yönetici', editor: 'Düzenleyen', commenter: 'Yorumcu', viewer: 'İzleyen' };
