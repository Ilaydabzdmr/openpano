// Proje yetkisi ve /api/p/:id uçları. Kural: her pano isteği önce panonun projesinin rolünü ProjectDO'dan okur;
// istemcinin söylediği rol/kimliğe güvenilmez. Proje yoksa (M8 öncesi pano) ilk erişimde tembel kurulur:
// proje kimliği = kök panonun kimliği, sahip = kök panonun sahibi. Eski BoardDO verisine dokunulmaz.

import { canManage, type ProjectRole } from '../shared/roles';
import type { BoardMeta } from '../shared/protocol';
import { checkLimit } from './limits';
import type { Env } from './index';
import type { User } from './auth';
import { isFail, tokenProject, type Fail } from './projectStore';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number, reason: string) => json({ error: reason }, status);
const asFail = (r: Fail) => json(r.code ? { error: r.error, code: r.code } : { error: r.error }, r.status);

export const project = (env: Env, id: string) => env.PROJECT.get(env.PROJECT.idFromName(id));
const boardStub = (env: Env, id: string) => env.BOARD.get(env.BOARD.idFromName(id));

/**
 * Projede etkin rol. Üyeyse kendi rolü; açık projede üye değilse (girişsiz dahil) `viewer` (salt okunur).
 * Proje yoksa kök panodan kurar (idempotent). Gizli projede üye olmayana 404 (varlığı sızdırılmaz); kök pano yoksa 404.
 * `member`: gerçek üyelik (okuma erişimi olan ama üye olmayanı ayırt etmek için).
 */
export const projectAccess = async (env: Env, projectId: string, user: User | null, rootMeta?: BoardMeta | null): Promise<{ role: ProjectRole; member: boolean } | Response> => {
  const p = project(env, projectId);
  let a = await p.access(user?.id ?? null);
  if (!a.ready) {
    const root = rootMeta ?? (await boardStub(env, projectId).getMeta());
    if (!root || !user) return fail(404, 'no such project');
    // Sahibi kayıtsız eski pano: ilk erişen sahiplenir (önceden zaten adresi bilen herkes yazabiliyordu).
    await p.init({ id: projectId, name: root.title, ownerId: root.ownerId ?? user.id, ownerName: root.ownerName ?? user.name, migratedFrom: root.id });
    await p.addBoard(root.id, null, root.title);
    a = await p.access(user.id);
  }
  if (a.role) return { role: a.role, member: true };
  return a.visibility === 'public' ? { role: 'viewer', member: false } : fail(404, 'no such project');
};

/** Panonun varlığı + projedeki rol. */
export const boardAccess = async (env: Env, id: string, user: User | null): Promise<{ meta: BoardMeta; role: ProjectRole } | Response> => {
  const meta = await boardStub(env, id).getMeta();
  if (!meta) return fail(404, 'no such board');
  const acc = await projectAccess(env, meta.rootId, user, meta.id === meta.rootId ? meta : undefined);
  return acc instanceof Response ? acc : { meta, role: acc.role };
};

const readJson = async (req: Request): Promise<Record<string, unknown>> => {
  try {
    const v = await req.json();
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const USER = /^[A-Za-z0-9_-]{1,64}$/;

/** /api/invites/:token/accept ve /api/p/:id/... uçları. Eşleşmezse null. */
export const handleProjectRoute = async (req: Request, env: Env, user: User | null, url: URL, ip: string): Promise<Response | null> => {
  const path = url.pathname;
  const accept = /^\/api\/invites\/([^/]+)\/accept$/.exec(path);
  if (accept) {
    if (req.method !== 'POST') return fail(405, 'method not allowed');
    // Jeton tahminine karşı IP başına sayılır.
    // Yerel e2e (DEV_AUTH) aynı IP'den çok kişi sokar; orada sayılmaz.
    const over = env.DEV_AUTH === '1' ? null : await checkLimit(env, 'invite', ip);
    if (over) return over;
    if (!user) return fail(401, 'sign in required');
    const token = decodeURIComponent(accept[1]);
    const pid = tokenProject(token);
    if (!pid) return fail(404, 'invalid invite');
    const r = await project(env, pid).accept(token, { id: user.id, name: user.name });
    if (isFail(r)) return asFail(r);
    // projectId = kök panonun kimliği; arayüz /pano/<projectId>'ye gider.
    return json(r);
  }

  const m = /^\/api\/p\/([A-Za-z0-9_-]{1,64})(?:\/(members|invites|invite-emails|join-requests)(?:\/([A-Za-z0-9_-]{1,64}))?(?:\/(approve|reject))?)?$/.exec(path);
  if (!m) return null;
  const [, pid, sub, arg, action] = m;
  const acc = await projectAccess(env, pid, user);
  if (acc instanceof Response) return acc;
  const p = project(env, pid);
  const method = req.method;

  // Proje sayfası: açık projede üye olmayan ve girişsiz de okur.
  if (!sub) {
    if (method === 'GET') {
      const d = await p.detail(user?.id ?? null);
      return d ? json({ ...d, role: acc.member ? acc.role : null }) : fail(404, 'no such project');
    }
    if (!user || !acc.member) return fail(403, 'forbidden');
    if (method === 'PATCH') {
      const r = await p.update(user.id, await readJson(req));
      return isFail(r) ? asFail(r) : json(r);
    }
    if (method === 'DELETE') {
      if (acc.role !== 'owner') return fail(403, 'only the owner can delete the project');
      await boardStub(env, pid).destroy();
      await p.destroy(user.id);
      return json({ ok: true });
    }
    return fail(405, 'method not allowed');
  }

  // Katılma istekleri: yalnız açık projede; kişi kendi isteğini atar/çeker, yönetenler karara bağlar.
  if (sub === 'join-requests') {
    if (!user) return fail(401, 'sign in required');
    if (!arg && method === 'POST') {
      const over = await checkLimit(env, 'project', user.id);
      if (over) return over;
      const r = await p.requestJoin({ id: user.id, name: user.name }, (await readJson(req)).note);
      return isFail(r) ? asFail(r) : json(r, 201);
    }
    if (arg === 'mine' && !action && method === 'DELETE') {
      const r = await p.withdrawJoin(user.id);
      return isFail(r) ? asFail(r) : new Response(null, { status: 204 });
    }
    if (!arg && method === 'GET') {
      const r = await p.joinRequests(user.id);
      return isFail(r) ? asFail(r) : json({ requests: r });
    }
    if (arg && action === 'approve' && method === 'POST') {
      const r = await p.approveJoin(user.id, arg, (await readJson(req)).role);
      return isFail(r) ? asFail(r) : json(r);
    }
    if (arg && action === 'reject' && method === 'POST') {
      const r = await p.rejectJoin(user.id, arg);
      return isFail(r) ? asFail(r) : new Response(null, { status: 204 });
    }
    return fail(405, 'method not allowed');
  }

  // Geri kalanı yalnız üyeler içindir.
  if (!user || !acc.member) return fail(403, 'forbidden');

  if (sub === 'members') {
    if (!arg) return method === 'GET' ? json({ me: user.id, role: acc.role, members: await p.members(), ...(canManage(acc.role) ? { pendingRequests: await p.pendingRequests() } : {}) }) : fail(405, 'method not allowed');
    if (!USER.test(arg)) return fail(400, 'bad user');
    if (method === 'PATCH') {
      const r = await p.setRole(user.id, arg, (await readJson(req)).role);
      return isFail(r) ? asFail(r) : json(r);
    }
    if (method === 'DELETE') {
      const r = await p.removeMember(user.id, arg);
      return isFail(r) ? asFail(r) : json(r);
    }
    return fail(405, 'method not allowed');
  }

  if (sub === 'invite-emails') return fail(501, 'e-posta daveti henüz açık değil (mail servisi kurulunca çalışır)');

  // invites
  if (!arg && method === 'GET') {
    const r = await p.invites(user.id);
    return isFail(r) ? asFail(r) : json(r);
  }
  if (!arg && method === 'POST') {
    const over = await checkLimit(env, 'invite', user.id);
    if (over) return over;
    const body = await readJson(req);
    const r = await p.createInvite(user.id, { role: body.role, expiresInDays: body.expiresInDays, maxUses: body.maxUses });
    if (isFail(r)) return asFail(r);
    // Jeton yalnız bu yanıtta; veritabanında özeti var. Adres: /join/<jeton>.
    return json({ url: `${url.origin}/join/${r.token}`, invite: r.invite });
  }
  if (arg && method === 'DELETE') {
    const r = await p.revokeInvite(user.id, arg);
    return isFail(r) ? asFail(r) : json(r);
  }
  return fail(405, 'method not allowed');
};
