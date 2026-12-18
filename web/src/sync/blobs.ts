// Files for image, audio, video and file cards: the bytes go to the server's
// blob store, the card keeps only the SHA-256 the server answers with.

import { csrfHeader } from '../auth';

export type Uploaded = { hash: string; size: number; fresh: boolean };

/** Types the server accepts (server/internal/blob). A file with another type is refused before upload. */
export const typeOf = (f: { type: string }): string => f.type || 'application/octet-stream';

/** Address of a stored file; `base` is '' when the page and the server share an origin. */
export const blobUrl = (base: string, board: string, hash: string): string => `${base}/api/blobs/${hash}?board=${encodeURIComponent(board)}`;

export const kindOfType = (type: string): 'image' | 'audio' | 'video' | 'file' => {
  const major = type.split('/')[0];
  return major === 'image' || major === 'audio' || major === 'video' ? major : 'file';
};

/** Uploads a file; throws Error with the server's reason on refusal. */
export const uploadBlob = async (base: string, board: string, file: Blob, doFetch: typeof fetch = fetch): Promise<Uploaded> => {
  const res = await doFetch(`${base}/api/blobs?board=${encodeURIComponent(board)}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': typeOf(file), ...csrfHeader() },
    body: file,
  });
  const body = (await res.json().catch(() => ({}))) as Partial<Uploaded> & { error?: string };
  if (!res.ok || typeof body.hash !== 'string') throw new Error(body.error ?? `upload failed (${res.status})`);
  return { hash: body.hash, size: body.size ?? 0, fresh: !!body.fresh };
};
