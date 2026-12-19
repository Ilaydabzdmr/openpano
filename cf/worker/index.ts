// Giriş noktası: kimlik, REST uçları, dosyalar (R2) ve pano WebSocket'inin Durable Object'e yönlendirilmesi.
// Statik arayüz `assets` ile sunulur; yalnız /api/* buraya düşer.

import { ID } from '../shared/specs';
import { signJwt, userFromRequest, type User } from './auth';
import { BoardDO } from './board';

export { BoardDO };

export interface Env {
  BOARD: DurableObjectNamespace<BoardDO>;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  /** Jeton imza anahtarı (yerelde --var ile, canlıda secret). */
  JWT_SECRET: string;
  /** "1" ise /api/dev/login açıktır (yalnız yerel geliştirme). */
  DEV_AUTH?: string;
}

const MAX_FILE = 25 * 1024 * 1024;
const MAX_TITLE = 200;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number, reason: string) => json({ error: reason }, status);

const board = (env: Env, id: string) => env.BOARD.get(env.BOARD.idFromName(id));

const readJson = async (req: Request): Promise<Record<string, unknown> | null> => {
  try {
    const v = await req.json();
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const title = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, MAX_TITLE) : fallback);

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(req);
    if (path === '/api/healthz') return json({ ok: true });
    if (path === '/api/config') return json({ devAuth: env.DEV_AUTH === '1' });

    if (path === '/api/dev/login' && req.method === 'POST') {
      if (env.DEV_AUTH !== '1') return fail(404, 'not found');
      const body = await readJson(req);
      const name = title(body?.name, '');
      if (!name) return fail(400, 'name required');
      // Aynı ad aynı hesap: kimlik addan türer (yerel deneme için yeterli).
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name.toLowerCase())));
      const id = `dev-${[...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
      const token = await signJwt({ sub: id, name, email: `${id}@dev.local` }, env.JWT_SECRET);
      return json({ token, user: { id, name } });
    }

    // Dosyayı adresi bilen okur (adres tahmin edilemez); <img>/<audio> Authorization başlığı gönderemez.
    const fileMatch = /^\/api\/files\/([A-Za-z0-9-]{36})$/.exec(path);
    if (fileMatch && req.method === 'GET') return serveFile(env, fileMatch[1]);

    const user = await userFromRequest(req, env.JWT_SECRET);
    if (!user) return fail(401, 'sign in required');

    if (path === '/api/me') return json({ id: user.id, name: user.name, email: user.email, avatarUrl: user.avatarUrl });
    if (path === '/api/home' && req.method === 'POST') return home(env, user);
    if (path === '/api/files' && req.method === 'PUT') return uploadFile(req, env, user, url);
    if (path === '/api/boards/summary' && req.method === 'POST') return summaries(req, env);
    if (path === '/api/boards' && req.method === 'POST') return createBoard(req, env, user);

    const m = /^\/api\/boards\/([^/]+)(?:\/(path|ws))?$/.exec(path);
    if (!m || !ID.test(m[1])) return fail(404, 'not found');
    const [, id, sub] = m;
    const stub = board(env, id);

    if (sub === 'ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return fail(426, 'expected websocket');
      const headers = new Headers(req.headers);
      headers.set('X-Pano-User', encodeURIComponent(user.id));
      headers.set('X-Pano-Name', encodeURIComponent(user.name));
      headers.set('X-Pano-Avatar', encodeURIComponent(user.avatarUrl ?? ''));
      return stub.fetch(new Request(req, { headers }));
    }
    if (sub === 'path') {
      const chain = [];
      for (let cur: string | null = id; cur && chain.length < 30; ) {
        const meta = await board(env, cur).getMeta();
        if (!meta) break;
        chain.unshift(meta);
        cur = meta.parentId;
      }
      return chain.length ? json(chain) : fail(404, 'no such board');
    }
    if (req.method === 'GET') {
      const state = await stub.getState();
      return state ? json(state) : fail(404, 'no such board');
    }
    if (req.method === 'PATCH') {
      const body = await readJson(req);
      const meta = await stub.rename(title(body?.title, 'Adsız pano'));
      return meta ? json(meta) : fail(404, 'no such board');
    }
    if (req.method === 'DELETE') {
      await stub.destroy();
      return json({ ok: true });
    }
    return fail(405, 'method not allowed');
  },
} satisfies ExportedHandler<Env>;

/** Kullanıcının ana panosu: ilk girişte kurulur. */
const home = async (env: Env, user: User) => {
  const id = `h-${user.id}`.slice(0, 64);
  const meta = await board(env, id).init(id, { title: 'Panom', parentId: null, rootId: id, ownerId: user.id, ownerName: user.name });
  return json(meta);
};

const createBoard = async (req: Request, env: Env, user: User) => {
  const body = await readJson(req);
  const id = typeof body?.id === 'string' ? body.id : '';
  const parentId = typeof body?.parentId === 'string' ? body.parentId : '';
  if (!ID.test(id) || !ID.test(parentId)) return fail(400, 'bad id');
  const parent = await board(env, parentId).getMeta();
  if (!parent) return fail(404, 'no such parent');
  const meta = await board(env, id).init(id, { title: title(body?.title, 'Yeni pano'), parentId, rootId: parent.rootId, ownerId: user.id, ownerName: user.name });
  return json(meta);
};

const summaries = async (req: Request, env: Env) => {
  const body = await readJson(req);
  const ids = Array.isArray(body?.ids) ? body.ids.filter((v): v is string => typeof v === 'string' && ID.test(v)).slice(0, 50) : [];
  const out: Record<string, { count: number; ownerId: string | null }> = {};
  await Promise.all(
    ids.map(async (id) => {
      const s = await board(env, id).summary();
      if (s) out[id] = s;
    }),
  );
  return json(out);
};

const uploadFile = async (req: Request, env: Env, user: User, url: URL) => {
  const size = Number(req.headers.get('Content-Length'));
  if (!Number.isFinite(size) || size <= 0) return fail(411, 'content-length required');
  if (size > MAX_FILE) return fail(413, 'file too large');
  const contentType = (req.headers.get('Content-Type') ?? 'application/octet-stream').slice(0, 120);
  const name = (url.searchParams.get('name') ?? 'dosya').slice(0, 200);
  const key = crypto.randomUUID();
  await env.FILES.put(key, req.body, { httpMetadata: { contentType }, customMetadata: { name, user: user.id } });
  return json({ url: `/api/files/${key}`, name, size, contentType });
};

const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|audio\/|video\/|application\/pdf)/;

const serveFile = async (env: Env, key: string) => {
  const obj = await env.FILES.get(key);
  if (!obj) return fail(404, 'not found');
  const type = obj.httpMetadata?.contentType ?? 'application/octet-stream';
  const headers = new Headers({
    'Content-Type': type,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': INLINE.test(type) ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(obj.customMetadata?.name ?? 'dosya')}`,
  });
  return new Response(obj.body, { headers });
};
