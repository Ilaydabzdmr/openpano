// Ana sayfa uçları: GET /api/projects?mine=1, POST /api/projects, GET /api/explore.
// Liste verisi DirectoryDO'dadır (directoryStore.ts); proje oluşturma ProjectDO + kök BoardDO'yu kurar.

import { checkLimit } from './limits';
import type { Env } from './index';
import type { User } from './auth';
import { MAX_DESCRIPTION, MAX_PROJECT_NAME } from './projectStore';
import { project, projectAccess } from './projects';
import type { Listed, Sort } from './directoryStore';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number, reason: string, code?: string) => json(code ? { error: reason, code } : { error: reason }, status);

const directory = (env: Env) => env.DIRECTORY.get(env.DIRECTORY.idFromName('index'));

/** Dizin satırını arayüzün ortak `Project` biçimine çevirir. */
const shape = (l: Listed) => ({
  id: l.id, name: l.name, description: l.description, visibility: l.visibility, owner: { id: l.ownerId, name: l.ownerName },
  boardCount: l.boardCount, updatedAt: l.updatedAt, myRole: l.myRole, joinStatus: l.joinStatus,
});

const SORTS: Sort[] = ['updated', 'boards', 'name'];

/** Girişsiz de açıktır; yalnız açık projeler. */
export const explore = async (env: Env, user: User | null, url: URL, ip: string): Promise<Response> => {
  const over = await checkLimit(env, 'explore', user?.id ?? ip);
  if (over) return over;
  const sort = url.searchParams.get('sort') as Sort | null;
  if (sort && !SORTS.includes(sort)) return fail(400, 'bad sort');
  const r = await directory(env).explore({
    userId: user?.id ?? null,
    q: (url.searchParams.get('q') ?? '').slice(0, 100),
    sort: sort ?? 'updated',
    cursor: url.searchParams.get('cursor') ?? undefined,
    limit: Number(url.searchParams.get('limit')) || undefined,
  });
  return json({ projects: r.projects.map(shape), nextCursor: r.nextCursor });
};

export const projects = async (req: Request, env: Env, user: User): Promise<Response> => {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    if (url.searchParams.get('mine') !== '1') return fail(400, 'mine=1 required');
    const role = url.searchParams.get('role');
    if (role && role !== 'owner' && role !== 'member') return fail(400, 'bad role');
    // M8 öncesi ana pano: varsa projeye çevrilir (boş "Panom" projesi açılmaz).
    const homeId = `h-${user.id}`.slice(0, 64);
    if (await env.BOARD.get(env.BOARD.idFromName(homeId)).getMeta()) await projectAccess(env, homeId, user);
    return json({ projects: (await directory(env).mine(user.id, (role ?? undefined) as 'owner' | 'member' | undefined)).map(shape) });
  }
  if (req.method !== 'POST') return fail(405, 'method not allowed');

  const over = await checkLimit(env, 'project', user.id);
  if (over) return over;
  let body: Record<string, unknown> = {};
  try {
    const v = await req.json();
    if (v && typeof v === 'object' && !Array.isArray(v)) body = v as Record<string, unknown>;
  } catch {
    /* boş gövde: aşağıda ad hatası */
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > MAX_PROJECT_NAME) return fail(400, `name must be 1..${MAX_PROJECT_NAME} characters`);
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (description.length > MAX_DESCRIPTION) return fail(400, `description must be at most ${MAX_DESCRIPTION} characters`);
  if (body.visibility !== 'private' && body.visibility !== 'public') return fail(400, 'visibility must be private or public');
  if (await directory(env).nameTaken(user.id, name)) return fail(409, 'you already have a project with this name');

  const id = crypto.randomUUID();
  await env.BOARD.get(env.BOARD.idFromName(id)).init(id, { title: name, parentId: null, rootId: id, ownerId: user.id, ownerName: user.name });
  const p = project(env, id);
  await p.init({ id, name, ownerId: user.id, ownerName: user.name, visibility: body.visibility, description });
  await p.addBoard(id, null, name);
  return json(await p.summary(user.id), 201);
};
