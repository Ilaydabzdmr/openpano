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
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status}`);
  return (await res.json()) as T;
};

const toMeta = (m: { id: string; title: string; parentId: string | null; ownerId?: string | null }): BoardMeta => ({ id: m.id, title: m.title, parentId: m.parentId, ownerId: m.ownerId ?? null });

/** Kullanıcının ana panosu (yoksa kurulur). */
export const loadRootBoard = async (): Promise<BoardMeta | null> => toMeta(await call('/api/home', { method: 'POST' }));

export const loadBoardContent = async (id: string): Promise<BoardContent> => {
  const res = await call<{ board: BoardMeta; seq: number; state: Parameters<typeof Doc.fromJSON>[0] }>(`/api/boards/${encodeURIComponent(id)}`);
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
    const timeout = window.setTimeout(() => finish(new Error('Kartlar yazılamadı.')), 15_000);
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

/** Bağlantı önizlemesi: sunucu tarafı getirme (SSRF riski) M7 parça 3'e bırakıldı. */
export const fetchLinkPreview = async (_url: string): Promise<LinkPreview | null> => null;

export type UploadedFile = { url: string; name: string; size: number; contentType: string };

/** Dosya yükleme (görsel, ses, video, PDF, Office...). 25 MB. */
export const uploadBoardFile = async (file: File): Promise<UploadedFile> => {
  if (file.size > 25 * 1024 * 1024) throw new Error('Dosya 25 MB sınırını aşıyor.');
  const res = await authedFetch(`/api/files?name=${encodeURIComponent(file.name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  const body = (await res.json().catch(() => null)) as (UploadedFile & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? 'Dosya yüklenemedi.');
  return body;
};
export const uploadFile = uploadBoardFile;

export { defaultData, defaultSize } from './defaults';

