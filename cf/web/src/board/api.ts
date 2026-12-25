import type { Conflict, DiffEntry, Pick } from '../../../shared/content';
import { Doc } from '../../../shared/doc';
import { authedFetch, getToken } from '../auth';
import { BoardClient } from '../sync/client';
import { diffOps, stableKey } from '../sync/mapping';
import type { BoardContent, BoardMeta, BoardNode, BoardPeer, LinkPreview } from './types';
import { docEdges, docNodes } from '../sync/mapping';

/* Pano verisinin tek kapısı: REST (worker/index.ts) + canlı eşitleme (sync/client.ts). */

export { stableKey };
export const newId = () => crypto.randomUUID();

const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const res = await authedFetch(path, { ...init, headers });
  if (res.status === 429) throw new Error('You are going too fast. Wait a few seconds and try again.');
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status}`);
  return (await res.json()) as T;
};

const toMeta = (m: { id: string; title: string; parentId: string | null; ownerId?: string | null }): BoardMeta => ({ id: m.id, title: m.title, parentId: m.parentId, ownerId: m.ownerId ?? null });

/** Kullanıcının ana panosu; silinmişse yenisi kurulmaz (yoksa null). */
export const loadRootBoard = async (): Promise<BoardMeta | null> => {
  const res = await authedFetch('/api/home', { method: 'POST' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`POST /api/home: ${res.status}`);
  return toMeta((await res.json()) as Parameters<typeof toMeta>[0]);
};

export const loadBoardContent = async (id: string, branch = 'main'): Promise<BoardContent> => {
  const q = branch === 'main' ? '' : `?branch=${encodeURIComponent(branch)}`;
  const res = await call<{ board: BoardMeta; seq: number; state: Parameters<typeof Doc.fromJSON>[0] }>(`/api/boards/${encodeURIComponent(id)}${q}`);
  const doc = Doc.fromJSON(res.state);
  return { meta: toMeta(res.board), nodes: docNodes(doc), edges: docEdges(doc), doc, seq: res.seq };
};

export const loadBoardPath = async (id: string): Promise<BoardMeta[]> => (await call<BoardMeta[]>(`/api/boards/${encodeURIComponent(id)}/path`)).map(toMeta);

export const createChildBoard = async (parentId: string, title: string, id: string = newId()): Promise<BoardMeta> =>
  toMeta(await call('/api/boards', { method: 'POST', body: JSON.stringify({ id, parentId, title }) }));

export const renameBoard = async (id: string, title: string) => {
  await call(`/api/boards/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) });
};

export const deleteBoard = async (id: string) => {
  await call(`/api/boards/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

type Summaries = Record<string, { count: number; ownerId: string | null }>;
const summary = (ids: string[]): Promise<Summaries> =>
  ids.length ? call<Summaries>('/api/boards/summary', { method: 'POST', body: JSON.stringify({ ids }) }) : Promise.resolve({});

export const loadCardCounts = async (ids: string[]): Promise<Record<string, number>> =>
  Object.fromEntries(Object.entries(await summary(ids)).map(([k, v]) => [k, v.count] as const));

export const loadBoardOwners = async (ids: string[]): Promise<Record<string, string | null>> =>
  Object.fromEntries(Object.entries(await summary(ids)).map(([k, v]) => [k, v.ownerId]));

/** Sütunu panoya çevirirken yeni panoya kartları yazar: kısa ömürlü bir bağlantı açar, onay gelince kapatır. */
export const seedBoardCards = (boardId: string, nodes: BoardNode[]): Promise<void> =>
  new Promise((resolve, reject) => {
    const doc = new Doc();
    let wrote = false;
    const timeout = window.setTimeout(() => finish(new Error('Cards could not be saved.')), 15_000);
    const finish = (err?: Error) => {
      window.clearTimeout(timeout);
      client.close();
      if (err) reject(err);
      else resolve();
    };
    const noop = () => undefined;
    const client: BoardClient = new BoardClient(
      { boardId, doc, seq: 0, token: getToken },
      {
        onRemote: noop,
        onReset: noop,
        onStatus: noop,
        onPending: (n) => {
          if (wrote && n === 0) finish();
        },
        onPeers: noop,
        onCursor: noop,
        onMeta: noop,
        onReject: (r) => finish(new Error(r)),
      },
    );
    wrote = true;
    client.write(diffOps(doc, nodes, [], client.clock));
    client.connect();
  });

/** Üyelik/rol yok: Assign listesi arayüzde yalnız kendini gösterir. */
export const loadBoardMembers = async (): Promise<BoardPeer[]> => [];

/** Bağlantı önizlemesi: sunucu adrese gider (worker/preview.ts, SSRF korumalı); görseli tarayıcı doğrudan https'ten yükler. */
export const fetchLinkPreview = async (url: string): Promise<LinkPreview | null> => {
  const res = await call<{ preview: LinkPreview | null }>(`/api/preview?url=${encodeURIComponent(url)}`);
  return res.preview;
};

export type UploadedFile = { url: string; name: string; size: number; contentType: string };

/** Dosya yükleme (görsel, ses, video, PDF, Office...). 25 MB. */
export const uploadBoardFile = async (file: File): Promise<UploadedFile> => {
  if (file.size > 25 * 1024 * 1024) throw new Error('File is over the 25 MB limit.');
  const res = await authedFetch(`/api/files?name=${encodeURIComponent(file.name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  const body = (await res.json().catch(() => null)) as (UploadedFile & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? 'File could not be uploaded.');
  return body;
};
export const uploadFile = uploadBoardFile;

export { defaultData, defaultSize } from './defaults';


/* ---------- Sürüm geçmişi (cf/worker/index.ts: /vc/*) ---------- */

export type VcLogEntry = { hash: string; parents: string[]; author: string; message: string; time: number };
export type VcBranch = { name: string; head: string | null; author: string; created: number; base: string | null };
export type VcDiff = { entries: DiffEntry[]; truncated: boolean };
export type VcMerge = { applied: true; hash: string } | { applied: false; upToDate: true } | { applied: false; conflicts: Conflict[] };

const vcPath = (id: string, op: string, query = '') => `/api/boards/${encodeURIComponent(id)}/vc/${op}${query}`;
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const vcLog = (id: string, branch: string) => call<VcLogEntry[]>(vcPath(id, 'log', `?branch=${encodeURIComponent(branch)}&limit=50`));
export const vcBranches = (id: string) => call<VcBranch[]>(vcPath(id, 'branches'));
export const vcDiff = (id: string, from: string, to: string) => call<VcDiff>(vcPath(id, 'diff', `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`));
export const vcCommit = (id: string, branch: string, message: string) => call<{ hash: string; unchanged: boolean }>(vcPath(id, 'commit'), post({ branch, message }));
export const vcRevert = (id: string, branch: string, to: string) => call<{ hash: string }>(vcPath(id, 'revert'), post({ branch, to }));
export const vcCreateBranch = (id: string, name: string, from: string) => call<unknown>(vcPath(id, 'branch'), post({ name, from }));
export const vcDeleteBranch = (id: string, name: string) => call<unknown>(vcPath(id, 'branch', `?name=${encodeURIComponent(name)}`), { method: 'DELETE' });
export const vcMerge = (id: string, into: string, from: string, strategy: 'ours' | 'theirs' | 'lww' | undefined, picks: Pick[]) =>
  call<VcMerge>(vcPath(id, 'merge'), post({ into, from, strategy, picks }));

export type HistoryEntry = { user: string; srv: boolean; kind: 'created' | 'restored' | 'edited' | 'moved' | 'commented' | 'reacted' | 'deleted'; at: number; first: number; count: number };
export type CardHistory = {
  kind: string;
  deleted: boolean;
  created: HistoryEntry | null;
  edited: HistoryEntry | null;
  moved: HistoryEntry | null;
  events: HistoryEntry[];
  people: number;
  total: number;
  names: Record<string, { name: string; avatar?: string }>;
};

/** Kartı kim ekledi, kim en son değiştirdi: sunucunun commit kayıtlarından. */
export const loadCardHistory = (boardId: string, cardId: string, branch = 'main') =>
  call<CardHistory>(`/api/boards/${encodeURIComponent(boardId)}/history/${encodeURIComponent(cardId)}${branch === 'main' ? '' : `?branch=${encodeURIComponent(branch)}`}`);
