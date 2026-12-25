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
    super(`Error ${status}`);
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

export const updateProject = (id: string, patch: { name?: string; description?: string }) =>
  json<{ name: string; description: string }>(`/api/p/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const deleteProject = (id: string) => send(`/api/p/${encodeURIComponent(id)}`, { method: 'DELETE' });

export type PersonRow = { userId: string; name: string; role: string };
export const projectMembers = (id: string) => json<{ me: string; role: string | null; members: PersonRow[] }>(`/api/p/${encodeURIComponent(id)}/members`);
export const leaveProject = (id: string, me: string) => send(`/api/p/${encodeURIComponent(id)}/members/${encodeURIComponent(me)}`, { method: 'DELETE' });

export const projectDetail = (id: string) => json<ProjectDetail>(`/api/p/${encodeURIComponent(id)}`);

export const requestJoin = (id: string, note: string) => send(`/api/p/${encodeURIComponent(id)}/join-requests`, { method: 'POST', body: JSON.stringify({ note }) });
export const withdrawJoin = (id: string) => send(`/api/p/${encodeURIComponent(id)}/join-requests/mine`, { method: 'DELETE' });

const RTF = new Intl.RelativeTimeFormat('en-US', { numeric: 'always' });
/** "just now", "5 minutes ago", "3 days ago" (Intl, en-US). */
export const ago = (t: number) => {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return RTF.format(-Math.floor(s / 60), 'minute');
  if (s < 86400) return RTF.format(-Math.floor(s / 3600), 'hour');
  return RTF.format(-Math.floor(s / 86400), 'day');
};

/** Giriş sonrası dönülecek yol: yalnız site içi (açık yönlendirme olmasın). */
export const safeNext = (v: string | null) => (v && v.startsWith('/') && !v.startsWith('//') ? v : '/');
export const loginUrl = (next: string) => `/giris?sonra=${encodeURIComponent(next)}`;
export const ROLE_LABEL: Record<string, string> = { owner: 'Owner', maintainer: 'Maintainer', editor: 'Editor', commenter: 'Commenter', viewer: 'Viewer' };

// ---- Proje dosyaları (yalnız metin/kod) ----
export type FileEntry = { name: string; path: string; kind: 'blob' | 'tree'; hash?: string; size?: number; count?: number };
export type FileChange = { path: string; status: 'new' | 'modified' | 'deleted' };
export type FileTree = { ref: string; head: string | null; entries: FileEntry[]; changes: FileChange[]; count: number; usage: number };

const pid = (id: string) => `/api/p/${encodeURIComponent(id)}`;
export const fileTree = (id: string, dir: string) => json<FileTree>(`${pid(id)}/tree?path=${encodeURIComponent(dir)}`);
export const fileText = async (id: string, hash: string) => (await send(`${pid(id)}/raw/${hash}`)).text();
export const rawUrl = (id: string, hash: string, name: string) => `${pid(id)}/raw/${hash}?name=${encodeURIComponent(name)}`;
export const fileUpload = async (id: string, path: string, body: Blob | string) => {
  const res = await authedFetch(`${pid(id)}/files?path=${encodeURIComponent(path)}`, { method: 'PUT', body });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { code?: string; error?: string } | null;
    throw Object.assign(new ApiError(res.status, b?.code), { detail: b?.error });
  }
  return (await res.json()) as { path: string; hash: string; size: number; deduped: boolean };
};
export const fileRemove = (id: string, path: string) => send(`${pid(id)}/files?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
export const saveFiles = (id: string, message: string) => send(`/api/boards/${encodeURIComponent(id)}/vc/commit`, { method: 'POST', body: JSON.stringify({ message }) });
