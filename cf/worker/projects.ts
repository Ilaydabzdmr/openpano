// Proje yetkisi ve /api/p/:id uçları. Kural: her pano isteği önce panonun projesinin rolünü ProjectDO'dan okur;
// istemcinin söylediği rol/kimliğe güvenilmez. Proje yoksa (M8 öncesi pano) ilk erişimde tembel kurulur:
// proje kimliği = kök panonun kimliği, sahip = kök panonun sahibi. Eski BoardDO verisine dokunulmaz.

import { canEdit, canManage, suggestBranch, type ProjectRole } from '../shared/roles';
import type { BoardMeta } from '../shared/protocol';
import { checkLimit } from './limits';
import type { Env } from './index';
import type { User } from './auth';
import { isFail, tokenProject, type Fail } from './projectStore';
import { MAX_INLINE, kindByPath, pathError } from '../shared/filetypes';
import { MAIN } from './board';
import { serveRaw } from './rawFile';
import { parsePicks } from './picks';
import { isPErr } from './proposals';
import type { Strategy } from '../shared/content';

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
export const boardAccess = async (env: Env, id: string, user: User | null): Promise<{ meta: BoardMeta; role: ProjectRole; member: boolean } | Response> => {
  const meta = await boardStub(env, id).getMeta();
  if (!meta) return fail(404, 'no such board');
  const acc = await projectAccess(env, meta.rootId, user, meta.id === meta.rootId ? meta : undefined);
  return acc instanceof Response ? acc : { meta, role: acc.role, member: acc.member };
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

  const m = /^\/api\/p\/([A-Za-z0-9_-]{1,64})(?:\/(members|invites|invite-emails|join-requests|tree|files|raw|proposals|suggestions)(?:\/([A-Za-z0-9_-]{1,64}))?(?:\/(approve|reject|diff|comments|reviews|merge|close|reopen))?)?$/.exec(path);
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

  // Dosya ağacı ve ham gövde: açık projede üye olmayan ve girişsiz de okur (private projede projectAccess 404 verdi).
  if (sub === 'tree' || sub === 'raw') {
    if (method !== 'GET') return fail(405, 'method not allowed');
    const over = await checkLimit(env, 'explore', user?.id ?? ip);
    if (over) return over;
    const root = boardStub(env, pid);
    if (sub === 'tree') {
      const ref = url.searchParams.get('ref') || MAIN;
      const dir = url.searchParams.get('path') ?? '';
      if (dir && pathError(dir)) return fail(400, 'bad path');
      const r = await root.fileTree(ref, dir);
      return 'error' in r ? fail(r.status, r.error) : json(r);
    }
    return serveRaw(await root.fileBody(arg ?? ''), arg ?? '', url.searchParams.get('name'));
  }

  // Açık projede üye olmayan girişli ziyaretçinin önerisi: kendi dalını gönderir (ana dala yazmaz); sahip /proposals'tan inceler.
  if (sub === 'suggestions') {
    if (arg || action) return fail(404, 'not found');
    if (!user) return fail(401, 'sign in required');
    if (acc.member) return fail(403, 'members open a proposal from their own branch');
    const root = boardStub(env, pid);
    const branch = suggestBranch(user.id);
    if (method === 'GET') return json((await root.propMine(branch)) ?? { title: null, rework: null });
    if (method !== 'POST') return fail(405, 'method not allowed');
    const over = await checkLimit(env, 'review', user.id);
    if (over) return over;
    const b = await readJson(req);
    const r = await root.propSuggest({ title: b.title, body: b.body, branch }, { id: user.id, name: user.name });
    return isPErr(r) ? json({ error: r.error, code: r.code }, r.status) : json(r, r.updated ? 200 : 201);
  }

  // Açık projede girişli herkes sahibi ve katkıcıları (yalnız ad + rol) görür; kapalı projede üye olmayan zaten 404 alır.
  if (sub === 'members' && !arg && method === 'GET' && user && !acc.member) {
    const merged = await boardStub(env, pid).propList('merged');
    const seen = new Set<string>();
    const contributors = isPErr(merged) ? [] : merged.proposals.filter((q) => (seen.has(q.authorId) ? false : (seen.add(q.authorId), true))).map((q) => ({ userId: q.authorId, name: q.authorName, role: 'contributor' }));
    const members = (await p.members()).map((m) => ({ userId: m.userId, name: m.name, role: m.role }));
    return json({ me: user.id, role: null, members: [...members, ...contributors.filter((c) => !members.some((m) => m.userId === c.userId))] });
  }

  // Geri kalanı yalnız üyeler içindir.
  if (!user || !acc.member) return fail(403, 'forbidden');

  if (sub === 'proposals') return proposals(req, env, user, acc.role, pid, arg, action, p);

  if (sub === 'files') {
    if (arg || (method !== 'PUT' && method !== 'DELETE')) return fail(405, 'method not allowed');
    if (!canEdit(acc.role)) return fail(403, 'read only');
    const over = await checkLimit(env, 'upload', user.id);
    if (over) return over;
    const path = url.searchParams.get('path') ?? '';
    const br = url.searchParams.get('branch') || MAIN;
    const pe = pathError(path);
    if (pe) return json({ error: pe, code: 'bad_path' }, 400);
    const root = boardStub(env, pid);
    if (method === 'DELETE') {
      const r = await root.fileDelete(br, path);
      return 'error' in r ? fail(r.status, r.error) : json(r);
    }
    // İkili (görsel/PDF) dosya R2 ister; 8b yalnız metin/kod. Gövdeyi okumadan reddedilir.
    if (kindByPath(path) === 'binary') {
      return json({ error: env.FILES ? 'Binary file (image/PDF) upload is not available yet.' : 'Binary file (image/PDF) upload is disabled on this deployment (R2 is off).', code: 'binary_disabled' }, 503);
    }
    const len = Number(req.headers.get('Content-Length'));
    if (!Number.isFinite(len) || req.headers.get('Content-Length') === null) return json({ error: 'content-length required', code: 'length_required' }, 411);
    if (len > MAX_INLINE) return json({ error: `text/code files can be at most ${MAX_INLINE / 1024 / 1024} MB`, code: 'too_large' }, 413);
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length > MAX_INLINE) return json({ error: `text/code files can be at most ${MAX_INLINE / 1024 / 1024} MB`, code: 'too_large' }, 413);
    const r = await root.filePut(br, path, bytes, { id: user.id, name: user.name });
    return 'error' in r ? json({ error: r.error, ...('code' in r ? { code: r.code } : {}) }, r.status) : json(r);
  }

  if (sub === 'members') {
    if (!arg && method === 'GET') return json({ me: user.id, role: acc.role, members: await p.members(), ...(canManage(acc.role) ? { pendingRequests: await p.pendingRequests() } : {}) });
    if (!arg) return fail(405, 'method not allowed');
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

  if (sub === 'invite-emails') return fail(501, 'email invites are not available yet');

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

/** Öneri uçları: /api/p/:id/proposals[/:n[/diff|comments|reviews|merge|close|reopen]]. Çağıran üyeliği doğruladı; kurallar BoardDO + shared/proposalRules'ta. */
const proposals = async (req: Request, env: Env, user: User, role: ProjectRole, pid: string, arg: string | undefined, action: string | undefined, p: ReturnType<typeof project>): Promise<Response> => {
  const root = boardStub(env, pid);
  const method = req.method;
  const done = (r: unknown, status = 200) => (isPErr(r) ? json({ error: r.error, code: r.code }, r.status) : json(r, status));
  const who = { id: user.id, name: user.name, role };
  const info = async () => {
    const i = await p.info();
    return { protectMain: !!i?.protectMain, editorSelfMerge: !!i?.editorSelfMerge };
  };
  const write = method !== 'GET';
  if (write) {
    const over = await checkLimit(env, 'review', user.id);
    if (over) return over;
  }
  if (!arg) {
    if (method === 'GET') return done(await root.propList(new URL(req.url).searchParams.get('state') ?? undefined));
    if (method !== 'POST') return fail(405, 'method not allowed');
    const b = await readJson(req);
    return done(await root.propOpen({ title: b.title, body: b.body, branch: b.branch }, who), 201);
  }
  if (!/^\d{1,9}$/.test(arg)) return fail(400, 'bad proposal');
  const n = Number(arg);
  if (!action) return method === 'GET' ? done(await root.propGet(n, { id: user.id, role }, await info())) : fail(405, 'method not allowed');
  if (action === 'diff') return method === 'GET' ? done(await root.propDiff(n)) : fail(405, 'method not allowed');
  if (method !== 'POST') return fail(405, 'method not allowed');
  const b = await readJson(req);
  if (action === 'comments') return done(await root.propComment(n, who, { anchor: b.anchor, body: b.body }), 201);
  if (action === 'reviews') return done(await root.propReview(n, who, { state: b.state, head: b.head, body: b.body }), 201);
  if (action === 'close' || action === 'reopen') return done(await root.propSetState(n, who, action === 'close' ? 'closed' : 'open', b.reason));
  if (action === 'merge') {
    const picks = parsePicks(b.picks);
    if (!picks) return fail(400, 'bad picks');
    const filePicks: Record<string, 'ours' | 'theirs'> = {};
    if (b.filePicks && typeof b.filePicks === 'object' && !Array.isArray(b.filePicks)) {
      for (const [k, v] of Object.entries(b.filePicks as Record<string, unknown>)) if (v === 'ours' || v === 'theirs') filePicks[k] = v;
    }
    const strategy = b.strategy === 'ours' || b.strategy === 'theirs' || b.strategy === 'lww' ? (b.strategy as Strategy) : undefined;
    const r = await root.propMerge(n, who, await info(), { head: b.head, main: b.main, picks, filePicks, strategy, message: b.message });
    if ('conflict' in r) return json({ error: 'merge conflicts', code: 'conflicts', conflicts: r.conflicts, fileConflicts: r.fileConflicts }, 409);
    return done(r);
  }
  return fail(404, 'not found');
};
