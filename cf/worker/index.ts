// Giriş noktası: kimlik, REST uçları, dosyalar (R2) ve pano WebSocket'inin Durable Object'e yönlendirilmesi.
// Statik arayüz `assets` ile sunulur; yalnız /api/* buraya düşer.

import { ID } from '../shared/specs';
import { signJwt, userFromRequest, type User } from './auth';
import { handleContact, isOwner, type Inbox } from './contact';
import { InboxDO } from './inbox';
import { NotifyDO } from './notifications';
import { BoardDO, MAIN, type VcErr } from './board';
import { VC_GUARDED_OPS, vcMainVerdict } from '../shared/proposalRules';
import { ProjectDO } from './project';
import { DirectoryDO } from './directory';
import { explore, projects } from './home';
import { boardAccess, handleProjectRoute, project, projectAccess } from './projects';
import { canEdit, suggestBranch } from '../shared/roles';
import { checkLimit, type LimitEnv } from './limits';
import { handlePreview } from './preview';
import { parsePicks } from './picks';
import type { Strategy } from '../shared/content';
import { parsePrefs } from '../shared/prefs';

export { BoardDO, DirectoryDO, InboxDO, NotifyDO, ProjectDO };

export interface Env extends LimitEnv {
  BOARD: DurableObjectNamespace<BoardDO>;
  /** R2 etkin değilse (ücretsiz hesapta kart gerektirir) bağlanmaz; dosya uçları 503 verir. */
  FILES?: R2Bucket;
  INBOX: DurableObjectNamespace<InboxDO>;
  NOTIFY: DurableObjectNamespace<NotifyDO>;
  PROJECT: DurableObjectNamespace<ProjectDO>;
  DIRECTORY: DurableObjectNamespace<DirectoryDO>;
  ASSETS: Fetcher;
  /** Gelen kutusunu açabilen tek e-posta (secret; tanımlı değilse gelen kutusu uçları kapalı). */
  OWNER_EMAIL?: string;
  /** Jeton imza anahtarı (yerelde --var ile, canlıda secret). */
  JWT_SECRET: string;
  /** Supabase proje adresi (açık değer) ve istemci anahtarı (publishable; istemcide olabilir). */
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  /** Bildirim e-postası: Gmail uygulama şifresi (secret). Yoksa e-posta kanalı sessizce kapalıdır. */
  SMTP_PASS?: string;
  SMTP_USER?: string;
  /** Pano sahibinin adresini Supabase Auth'tan okumak için (secret; yalnız sunucuda). */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** E-postadaki bağlantıların kökü. */
  APP_URL?: string;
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
    // Girişsiz de olsa her istek IP başına sayılır (jeton doğrulama ve dosya okuma dahil).
    const ip = req.headers.get('CF-Connecting-IP') ?? 'bilinmiyor';
    // Yerel e2e (DEV_AUTH) bütün kullanıcıları aynı IP'den sokar; orada sayılmaz.
    const limited = env.DEV_AUTH === '1' ? null : await checkLimit(env, 'ip', ip);
    if (limited) return limited;
    if (path === '/api/config') return json({ devAuth: env.DEV_AUTH === '1', supabaseUrl: env.SUPABASE_URL ?? null, supabaseKey: env.SUPABASE_PUBLISHABLE_KEY ?? null });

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

    // Yalnız yerel geliştirmede: ziyaret zamanlayıcısını ileri sararak bildirim özetini hemen üretir (DEV_AUTH kapalıysa yok).
    const sweep = /^\/api\/dev\/boards\/([A-Za-z0-9_-]{1,64})\/sweep$/.exec(path);
    if (sweep && req.method === 'POST') {
      if (env.DEV_AUTH !== '1') return fail(404, 'not found');
      const body = await readJson(req);
      const ms = typeof body?.advanceMs === 'number' && Number.isFinite(body.advanceMs) ? body.advanceMs : 0;
      return json({ closed: await board(env, sweep[1]).sweep(Date.now() + ms) });
    }

    // Dosyayı adresi bilen okur (adres tahmin edilemez); <img>/<audio> Authorization başlığı gönderemez.
    const fileMatch = /^\/api\/files\/([A-Za-z0-9-]{36}|[0-9a-f]{64})$/.exec(path);
    if (fileMatch && req.method === 'GET') return serveFile(env, fileMatch[1]);

    const user = await userFromRequest(req, { secret: env.JWT_SECRET, supabaseUrl: env.SUPABASE_URL });
    // İletişim: gönderme girişsiz; geçersiz jeton yok sayılır (kimliksiz kaydedilir).
    if (path === '/api/contact' || path.startsWith('/api/contact/')) {
      const inbox = env.INBOX.get(env.INBOX.idFromName('inbox')) as unknown as Inbox;
      return handleContact(req, env, inbox, user && { id: user.id, email: user.email }, () => checkLimit(env, 'contact', ip));
    }
    // Girişsiz yalnız okur: keşfet, açık projenin sayfası ve panosu (salt okunur). Gerisi 401.
    if (!user) {
      const readable = req.method === 'GET' && (path === '/api/explore' || /^\/api\/p\/[A-Za-z0-9_-]{1,64}(\/(tree|raw\/[0-9a-f]{64}))?$/.test(path) || /^\/api\/boards\/[^/]+(\/(path|vc\/(log|branches|diff)))?$/.test(path));
      const socket = req.method === 'GET' && /^\/api\/boards\/[^/]+\/ws$/.test(path);
      if (!readable && !socket) return fail(401, 'sign in required');
    }
    if (path === '/api/explore' && req.method === 'GET') return explore(env, user, url, ip);
    // Bağlantı önizlemesi: yalnız girişli; kullanıcı başına dar sınır, sonuç Cache API'de tutulur.
    if (path === '/api/preview' && req.method === 'GET') {
      if (!user) return fail(401, 'sign in required');
      const cache = typeof caches === 'undefined' ? null : (caches as unknown as { default: Cache }).default;
      return handlePreview(url, { cache, limit: () => checkLimit(env, 'preview', user.id) });
    }
    if (path === '/api/projects') return user ? projects(req, env, user) : fail(401, 'sign in required');

    // Yazan uçlar kullanıcı başına sayılır; GET (okuma) yalnız IP sınırına tabidir.
    if (user && req.method !== 'GET' && !path.endsWith('/summary') && path !== '/api/me' && path !== '/api/projects' && !path.includes('/join-requests')) {
      const over = await checkLimit(env, path === '/api/boards' ? 'create' : 'write', user.id);
      if (over) return over;
    }

    // Davet kabulü ve proje uçları (üyelik, davet linkleri).
    if (path.startsWith('/api/p/') || path.startsWith('/api/invites/')) {
      const res = await handleProjectRoute(req, env, user, url, ip);
      if (res) return res;
      return fail(404, 'not found');
    }

    if (!user && !path.startsWith('/api/boards/')) return fail(401, 'sign in required');
    if (user && path === '/api/me') return json({ id: user.id, name: user.name, email: user.email, avatarUrl: user.avatarUrl, owner: isOwner(user.email, env.OWNER_EMAIL) });
    if (user && path === '/api/me/prefs') return prefsRoute(req, env, user);
    if (user && path === '/api/notifications' && req.method === 'GET') {
      const stub = env.NOTIFY.get(env.NOTIFY.idFromName(user.id));
      await stub.setEmail(user.email);
      return json(await stub.list());
    }
    if (user && path === '/api/notifications/mail' && req.method === 'POST') {
      const body = (await req.json().catch(() => null)) as { on?: unknown } | null;
      if (typeof body?.on !== 'boolean') return fail(400, 'on must be a boolean');
      return json({ mail: await env.NOTIFY.get(env.NOTIFY.idFromName(user.id)).setMail(body.on) });
    }
    if (user && path === '/api/notifications/test-mail' && req.method === 'POST') {
      const stub = env.NOTIFY.get(env.NOTIFY.idFromName(user.id));
      await stub.setEmail(user.email);
      const r = await stub.testMail().catch((e: unknown) => ({ result: 'failed' as const, error: String(e).slice(0, 200) }));
      return json(r, r.result === 'failed' ? 502 : 200);
    }
    if (user && path === '/api/notifications/read' && req.method === 'POST') {
      await env.NOTIFY.get(env.NOTIFY.idFromName(user.id)).markAllRead();
      return json({ ok: true });
    }
    if (user && path === '/api/notifications' && req.method === 'DELETE') {
      await env.NOTIFY.get(env.NOTIFY.idFromName(user.id)).clearAll();
      return json({ ok: true });
    }
    const nd = user && req.method === 'DELETE' ? /^\/api\/notifications\/(\d{1,12})$/.exec(path) : null;
    if (user && nd) {
      await env.NOTIFY.get(env.NOTIFY.idFromName(user.id)).remove(Number(nd[1]));
      return json({ ok: true });
    }
    if (user && path === '/api/home' && req.method === 'POST') return home(env, user, url.searchParams.get('create') === '1');
    if (user && path === '/api/files' && req.method === 'PUT') return uploadFile(req, env, user, url);
    if (user && path === '/api/boards/summary' && req.method === 'POST') return summaries(req, env, user);
    if (user && path === '/api/boards' && req.method === 'POST') return createBoard(req, env, user);

    const m = /^\/api\/boards\/([^/]+)(?:\/(path|ws|suggest|vc\/[a-z]+|history\/[A-Za-z0-9_-]{1,64}))?$/.exec(path);
    if (!m || !ID.test(m[1])) return fail(404, 'not found');
    const [, id, sub] = m;
    const stub = board(env, id);
    // Yetki: panonun projesindeki rol ProjectDO'dan okunur (eski panolar için proje tembel kurulur).
    const acc = await boardAccess(env, id, user);
    if (acc instanceof Response) return acc;
    const { meta: boardMeta, role, member } = acc;
    const writing = req.method !== 'GET';
    // Girişsiz yalnız açık projeyi okur (yukarıdaki süzgeç yazmayı zaten 401'ler); kimlik gerektiren yerlerde misafir.
    const actor: User = user ?? { id: `anon-${crypto.randomUUID().slice(0, 8)}`, name: 'Guest', email: null };
    if (!user && writing) return fail(401, 'sign in required');

    if (sub === 'ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return fail(426, 'expected websocket');
      const over = await checkLimit(env, 'ws', user?.id ?? ip);
      if (over) return over;
      const headers = new Headers(req.headers);
      headers.set('X-Pano-User', encodeURIComponent(actor.id));
      headers.set('X-Pano-Name', encodeURIComponent(actor.name));
      headers.set('X-Pano-Avatar', encodeURIComponent(actor.avatarUrl ?? ''));
      const wsBranch = url.searchParams.get('branch') ?? MAIN;
      // Açık projede üye olmayan YALNIZ kendi öneri dalına yazabilir (o bağlantıda editor); ana dalda hep viewer kalır.
      const own = !!user && !member && role === 'viewer' && wsBranch === suggestBranch(user.id);
      headers.set('X-Pano-Branch', wsBranch);
      headers.set('X-Pano-Role', own ? 'editor' : role); // istemcinin gönderdiği X-Pano-* başlıkları burada ezilir
      headers.set('X-Pano-Suggest', own ? '1' : '');
      await project(env, boardMeta.rootId).addBoard(id, boardMeta.parentId, boardMeta.title); // açık WS'leri kapatabilmek için pano projeye kayıtlı olsun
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
    if (sub?.startsWith('history/')) {
      if (writing) return fail(405, 'method not allowed');
      const h = await stub.cardHistory(url.searchParams.get('branch') ?? MAIN, sub.slice(8));
      if (!h) return fail(404, 'no such card');
      // Pano adını hiç görmediyse (eski commit'ler) proje üyelerinden tamamla.
      const missing = [h.created, h.edited, h.moved, ...h.events].some((e) => e && !e.srv && !h.names[e.user]);
      if (missing) for (const m of await project(env, boardMeta.rootId).members()) h.names[m.userId] ??= { name: m.name };
      return json(h);
    }
    // Açık projede üye olmayanın öneri dalını açar (yoksa ana panodan kurar). Yalnız girişli, yalnız üye olmayan.
    if (sub === 'suggest') {
      if (req.method !== 'POST') return fail(405, 'method not allowed');
      if (!user) return fail(401, 'sign in required');
      if (member) return fail(403, 'members edit the board or open a proposal');
      const r = await stub.vcSuggest(suggestBranch(user.id), user.name);
      return 'error' in r ? fail(r.status, r.error) : json(r);
    }
    if (sub?.startsWith('vc/')) {
      if (writing && !canEdit(role)) return fail(403, 'read only');
      return vc(req, stub, sub.slice(3), actor, url, id === boardMeta.rootId ? project(env, boardMeta.rootId) : null);
    }
    if (req.method === 'GET') {
      const state = await stub.getState(url.searchParams.get('branch') ?? MAIN);
      return state ? json(state) : fail(404, 'no such board');
    }
    if (req.method === 'PATCH') {
      if (!canEdit(role)) return fail(403, 'read only');
      const body = await readJson(req);
      const meta = await stub.rename(title(body?.title, 'Untitled board'));
      return meta ? json(meta) : fail(404, 'no such board');
    }
    if (req.method === 'DELETE') {
      // Kök panoyu silmek projeyi silmektir: yalnız owner.
      if (id === boardMeta.rootId ? role !== 'owner' : !canEdit(role)) return fail(403, 'forbidden');
      await stub.destroy();
      if (id === boardMeta.rootId) await project(env, id).destroy(actor.id);
      else for (const child of await project(env, boardMeta.rootId).removeBoard(id)) if (child !== id) await board(env, child).destroy();
      return json({ ok: true });
    }
    return fail(405, 'method not allowed');
  },
} satisfies ExportedHandler<Env>;

/** Hesap tercihleri (tema, vurgu): yalnız oturum sahibi kendini okur ve yazar; PUT yazan uç olarak kullanıcı başına sınırlanır. */
const prefsRoute = async (req: Request, env: Env, user: User) => {
  const dir = env.DIRECTORY.get(env.DIRECTORY.idFromName('index'));
  if (req.method === 'GET') return json(await dir.getPrefs(user.id));
  if (req.method !== 'PUT') return fail(405, 'method not allowed');
  const next = parsePrefs(await readJson(req), await dir.getPrefs(user.id));
  return next ? json(await dir.setPrefs(user.id, next)) : fail(400, 'invalid prefs');
};

/**
 * Kullanıcının ana panosu. Yalnızca VAR OLANI döner: silinen "My board" kendiliğinden geri kurulmaz.
 * Ana pano yoksa kullanıcının ilk sahip olduğu projenin kök panosuna düşer, hiç projesi yoksa 404.
 * Boş bir ana pano kurmak yalnız `?create=1` ile olur (testler ve ilk kurulum için; arayüz çağırmaz).
 */
const home = async (env: Env, user: User, create: boolean) => {
  const id = `h-${user.id}`.slice(0, 64);
  let meta = await board(env, id).getMeta();
  if (!meta && create) meta = await board(env, id).init(id, { title: 'My board', parentId: null, rootId: id, ownerId: user.id, ownerName: user.name });
  if (meta) {
    const acc = await projectAccess(env, id, user, meta);
    if (!(acc instanceof Response)) return json(meta);
  }
  const first = (await env.DIRECTORY.get(env.DIRECTORY.idFromName('index')).mine(user.id, 'owner'))[0];
  const root = first ? await board(env, first.id).getMeta() : null;
  return root ? json(root) : fail(404, 'no board');
};

const createBoard = async (req: Request, env: Env, user: User) => {
  const body = await readJson(req);
  const id = typeof body?.id === 'string' ? body.id : '';
  const parentId = typeof body?.parentId === 'string' ? body.parentId : '';
  if (!ID.test(id) || !ID.test(parentId)) return fail(400, 'bad id');
  const access = await boardAccess(env, parentId, user);
  if (access instanceof Response) return access.status === 404 ? fail(404, 'no such parent') : access;
  if (!canEdit(access.role)) return fail(403, 'read only');
  const parent = access.meta;
  const meta = await board(env, id).init(id, { title: title(body?.title, 'New board'), parentId, rootId: parent.rootId, ownerId: user.id, ownerName: user.name });
  // Var olan başka bir projenin panosunun kimliği verildiyse onun bilgisini sızdırma.
  if (meta.rootId !== parent.rootId) return fail(409, 'board id taken');
  await project(env, parent.rootId).addBoard(id, parentId, meta.title);
  return json(meta);
};

const summaries = async (req: Request, env: Env, user: User) => {
  const body = await readJson(req);
  const ids = Array.isArray(body?.ids) ? body.ids.filter((v): v is string => typeof v === 'string' && ID.test(v)).slice(0, 50) : [];
  const out: Record<string, { count: number; ownerId: string | null }> = {};
  await Promise.all(
    ids.map(async (id) => {
      // Yalnız erişebildiği projelerin panoları.
      const acc = await boardAccess(env, id, user);
      if (acc instanceof Response) return;
      const s = await board(env, id).summary();
      if (s) out[id] = s;
    }),
  );
  return json(out);
};

const uploadFile = async (req: Request, env: Env, user: User, url: URL) => {
  const files = env.FILES;
  if (!files) return fail(503, 'File upload is disabled on this deployment (R2 is off).');
  const size = Number(req.headers.get('Content-Length'));
  if (!Number.isFinite(size) || size <= 0) return fail(411, 'content-length required');
  if (size > MAX_FILE) return fail(413, 'file too large');
  const contentType = (req.headers.get('Content-Type') ?? 'application/octet-stream').slice(0, 120);
  const name = (url.searchParams.get('name') ?? 'dosya').slice(0, 200);
  // İçerik adresli: aynı baytlar tek nesne. Anahtar, JWT_SECRET ile anahtarlı SHA-256'dır (HMAC); böylece aynı dosya
  // tek kez saklanır ama adres içerikten (dosyayı bilen biri tarafından) türetilemez.
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_FILE) return fail(413, 'bad file size');
  const mac = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.JWT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sum = new Uint8Array(await crypto.subtle.sign('HMAC', mac, bytes));
  const key = [...sum].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (!(await files.head(key))) await files.put(key, bytes, { httpMetadata: { contentType }, customMetadata: { name, user: user.id } });
  return json({ url: `/api/files/${key}`, name, size, contentType });
};

const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|audio\/|video\/|application\/pdf)/;

const serveFile = async (env: Env, key: string) => {
  const obj = await env.FILES?.get(key);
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

const isErr = (r: unknown): r is VcErr => typeof r === 'object' && r !== null && 'error' in r && 'status' in r;
const BRANCH_Q = (url: URL) => url.searchParams.get('branch') ?? MAIN;
const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Sürüm kontrolü uçları: /api/boards/:id/vc/{log,branches,diff,commit,revert,branch,merge}. */
const vc = async (req: Request, stub: ReturnType<typeof board>, op: string, user: User, url: URL, proj: ReturnType<typeof project> | null) => {
  const get = req.method === 'GET';
  const body = get ? {} : ((await readJson(req)) ?? {});
  // protectMain: ana dala doğrudan yazan üç uç korumalı projede 409 verir (öneri akışı kuralları atlanamaz).
  if (proj && !get && (VC_GUARDED_OPS as readonly string[]).includes(op)) {
    const info = await proj.info();
    const v = vcMainVerdict(op, str(op === 'merge' ? body.into : body.branch, 40) || MAIN, { protectMain: !!info?.protectMain, defaultBranch: info?.defaultBranch ?? MAIN });
    if (!v.ok) return json({ error: v.error, code: v.code }, v.status);
  }
  const done = (r: unknown) => (isErr(r) ? fail(r.status, r.error) : json(r));
  switch (op) {
    case 'log':
      return get ? done(await stub.vcLog(BRANCH_Q(url), Number(url.searchParams.get('limit')) || 50)) : fail(405, 'method not allowed');
    case 'branches':
      return get ? done(await stub.vcBranches()) : fail(405, 'method not allowed');
    case 'diff':
      return get ? done(await stub.vcDiff(url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? '')) : fail(405, 'method not allowed');
    case 'commit':
      if (get) return fail(405, 'method not allowed');
      return done(await stub.vcCommit(str(body.branch, 40) || MAIN, str(body.message), user.name, body.expect === undefined ? undefined : typeof body.expect === 'string' ? body.expect : null));
    case 'revert':
      return get ? fail(405, 'method not allowed') : done(await stub.vcRevert(str(body.branch, 40) || MAIN, str(body.to, 64), user.name));
    case 'branch':
      if (req.method === 'DELETE') return done(await stub.vcDeleteBranch(url.searchParams.get('name') ?? '', user.name));
      return get ? fail(405, 'method not allowed') : done(await stub.vcBranch(str(body.name, 40), str(body.from, 64) || MAIN, user.name));
    case 'merge': {
      if (get) return fail(405, 'method not allowed');
      const picks = parsePicks(body.picks);
      if (!picks) return fail(400, 'bad picks');
      const strategy = typeof body.strategy === 'string' ? (body.strategy as Strategy) : undefined;
      return done(await stub.vcMerge(str(body.into, 40) || MAIN, str(body.from, 40), user.name, strategy, picks, str(body.message) || undefined));
    }
    default:
      return fail(404, 'not found');
  }
};
