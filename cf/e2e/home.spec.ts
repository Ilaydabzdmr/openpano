import { expect, type Browser, type Page } from '@playwright/test';
import { test } from './test';

import { api, invitePath, stamp } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);
const card = (id: string, text: string) => ({ type: 'card.create', id, kind: 'note', fields: { pos: { x: 100, y: 100 }, size: { w: 240 }, 'd.text': text }, stamp: stamp(0) });

/** Ana sayfadan başlar, dev girişi yapar (tuvale düşmez). */
const signIn = async (browser: Browser, name: string, path = '/giris') => {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(path);
  if (!page.url().includes('/giris')) await page.goto(`/giris?sonra=${encodeURIComponent(path)}`);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: /Enter/ }).click();
  await expect(page.getByLabel('Your name')).toHaveCount(0);
  return page;
};
const guest = async (browser: Browser) => (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();

const create = async (page: Page, name: string, visibility: 'public' | 'private') => {
  const r = await api<{ id: string }>(page, 'POST', '/api/projects', { name, description: `${name} aciklamasi`, visibility });
  expect(r.status).toBe(201);
  return r.body.id;
};

/** Girişsiz WebSocket: yalnız okuyabilmeli, yazamamalı. */
const guestSend = (page: Page, boardId: string, ops: unknown[]) =>
  page.evaluate(
    ({ id, ops }) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`ws://${location.host}/api/boards/${id}/ws`, ['pano.v1']);
        ws.onclose = () => resolve('closed');
        ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: 1, client: 'guest1', since: null }));
        ws.onmessage = (e) => {
          const m = JSON.parse(String(e.data));
          if (m.t === 'sync') ws.send(JSON.stringify({ t: 'txn', cs: Date.now(), ops }));
          if (m.t === 'commit') resolve('commit');
          if (m.t === 'reject') resolve(`reject: ${m.reason}`);
        };
        setTimeout(() => resolve('timeout'), 8000);
      }),
    { id: boardId, ops },
  );

test('acik proje: kesfette gorunur, istek atilir, owner onaylar, uye yazabilir', async ({ browser }) => {
  const tag = uid();
  const name = `Acik${tag}`;
  const owner = await signIn(browser, `Sahip${tag}`);
  const id = await create(owner, name, 'public');

  const other = await signIn(browser, `Gelen${tag}`, '/');
  await other.getByRole('searchbox', { name: 'Search public projects' }).fill(name);
  const found = other.getByTestId('project-card').filter({ hasText: name });
  await expect(found).toHaveCount(1);
  await found.click();
  await expect(other).toHaveURL(new RegExp(`/p/${id}$`));
  await other.getByRole('button', { name: 'Request to join' }).click();
  await other.getByPlaceholder(/Introduce yourself briefly/).fill('merhaba');
  await other.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect(other.getByText('Request pending')).toBeVisible();
  // mükerrer istek 409 pending
  const dup = await api<{ code: string }>(other, 'POST', `/api/p/${id}/join-requests`, {});
  expect(dup.status).toBe(409);
  expect(dup.body.code).toBe('pending');

  // geri çek, yeniden iste
  await other.getByRole('button', { name: 'Withdraw request' }).click();
  await expect(other.getByRole('button', { name: 'Request to join' })).toBeVisible();
  expect((await api(other, 'POST', `/api/p/${id}/join-requests`, { note: 'tekrar' })).status).toBe(201);

  // editor yetkisiz: uçlar 403 (önce owner onaylamadan başka biri deneyemez; üye olmayan 403)
  expect((await api(other, 'GET', `/api/p/${id}/join-requests`)).status).toBe(403);

  // owner Paylaş panelinde görür ve onaylar
  await owner.goto(`/pano/${id}`);
  await expect(owner.getByRole('img', { name: '1 pending requests' })).toBeVisible({ timeout: 10_000 });
  await owner.getByRole('button', { name: /^Share/ }).click();
  await expect(owner.getByText('Join requests (1)')).toBeVisible();
  await owner.getByLabel(/Role for/).selectOption('editor');
  await owner.getByRole('button', { name: /Approve request/ }).click();
  await expect(owner.getByTestId('member').filter({ hasText: `Gelen${tag}` })).toBeVisible();

  // gelen artık Projelerim'de, keşfette değil; yazabilir
  await other.goto('/');
  await expect(other.getByTestId('project-card').filter({ hasText: name })).toHaveCount(1);
  const exp = await api<{ projects: { id: string }[] }>(other, 'GET', `/api/explore?q=${name}`);
  expect(exp.body.projects.map((p) => p.id)).not.toContain(id);
  const bid = id;
  await other.goto(`/pano/${bid}`);
  await expect(other.getByLabel('Add card')).toBeVisible();
  const wrote = await api(other, 'POST', '/api/boards/summary', { ids: [bid] });
  expect(wrote.status).toBe(200);
});

test('reddedilen uye olmaz; 3 retten sonra yeniden istek 409 limit', async ({ browser }) => {
  const tag = uid();
  const owner = await signIn(browser, `Sahip${tag}`);
  const id = await create(owner, `Ret${tag}`, 'public');
  const x = await signIn(browser, `Ret${tag}x`, '/');
  for (let i = 0; i < 3; i++) {
    expect((await api(x, 'POST', `/api/p/${id}/join-requests`, {})).status).toBe(201);
    const list = await api<{ requests: { id: string }[] }>(owner, 'GET', `/api/p/${id}/join-requests`);
    expect((await api(owner, 'POST', `/api/p/${id}/join-requests/${list.body.requests[0].id}/reject`, {})).status).toBe(204);
  }
  const again = await api<{ code: string }>(x, 'POST', `/api/p/${id}/join-requests`, {});
  expect(again.status).toBe(409);
  expect(again.body.code).toBe('limit');
  expect((await api(x, 'GET', `/api/p/${id}`)).body).toMatchObject({ myRole: null, joinStatus: 'blocked' });
});

test('gizli proje: kesifte yok, yabanciya ve girissize 404', async ({ browser }) => {
  const tag = uid();
  const name = `Gizli${tag}`;
  const owner = await signIn(browser, `Sahip${tag}`);
  const id = await create(owner, name, 'private');
  const mine = await api<{ projects: { id: string }[] }>(owner, 'GET', '/api/projects?mine=1');
  expect(mine.body.projects.map((p) => p.id)).toContain(id);
  expect((await api<{ projects: { id: string }[] }>(owner, 'GET', `/api/explore?q=${name}`)).body.projects).toHaveLength(0);

  const x = await signIn(browser, `Yabanci${tag}`, '/');
  expect((await api<{ projects: { id: string }[] }>(x, 'GET', `/api/explore?q=${name}`)).body.projects).toHaveLength(0);
  expect((await api(x, 'GET', `/api/p/${id}`)).status).toBe(404);
  expect((await api(x, 'GET', `/api/boards/${id}`)).status).toBe(404);
  expect((await api(x, 'POST', `/api/p/${id}/join-requests`, {})).status).toBe(404);
  await x.goto(`/p/${id}`);
  await expect(x.getByText('This project was not found.')).toBeVisible();

  const g = await guest(browser);
  await g.goto('/');
  expect((await api(g, 'GET', `/api/p/${id}`)).status).toBe(404);
  expect((await api(g, 'GET', `/api/boards/${id}`)).status).toBe(404);
  await g.goto(`/p/${id}`);
  await expect(g.getByText('This project was not found.')).toBeVisible();
});

test('girissiz: ana sayfa acilir, acik proje salt okunur, yazma 401/reddedilir', async ({ browser }) => {
  const tag = uid();
  const name = `Misafir${tag}`;
  const owner = await signIn(browser, `Sahip${tag}`);
  const id = await create(owner, name, 'public');

  const g = await guest(browser);
  await g.goto('/');
  await expect(g.getByRole('heading', { name: /Work together/ })).toBeVisible();
  await g.getByRole('searchbox', { name: 'Search public projects' }).fill(name);
  await g.getByTestId('project-card').filter({ hasText: name }).click();
  await expect(g.getByRole('link', { name: 'Log in to request to join' })).toBeVisible();
  await expect(g.getByText('You are viewing this project read-only.')).toBeVisible();
  await expect(g.getByRole('button', { name: 'Fork' })).toHaveCount(0);

  await g.goto(`/pano/${id}`);
  await expect(g.getByText('You are viewing this project read-only.')).toBeVisible();
  expect((await api(g, 'POST', '/api/projects', { name: 'x', visibility: 'private' })).status).toBe(401);
  expect((await api(g, 'POST', `/api/p/${id}/join-requests`, {})).status).toBe(401);
  expect((await api(g, 'PATCH', `/api/boards/${id}`, { title: 'hack' })).status).toBe(401);
  expect(await guestSend(g, id, [card('g1', 'misafir')])).toMatch(/^reject/);
});

test('yeni proje formu: varsayilan Gizli, olusturunca proje sayfasi; ayni ad 409', async ({ browser }) => {
  const tag = uid();
  const p = await signIn(browser, `Form${tag}`, '/yeni');
  await p.goto('/yeni');
  await expect(p.getByRole('radio', { name: /Private/ })).toBeChecked();
  await p.getByLabel('Ad', { exact: true }).fill(`Form${tag}`);
  await p.getByRole('radio', { name: /Public/ }).check();
  await expect(p.getByText('not logged in')).toBeVisible();
  await p.getByRole('radio', { name: /Private/ }).check();
  await p.getByRole('button', { name: 'Create project' }).click();
  await expect(p).toHaveURL(/\/p\/[0-9a-f-]+$/);
  await expect(p.getByRole('heading', { level: 1, name: `Form${tag}` })).toBeVisible();
  expect((await api(p, 'POST', '/api/projects', { name: `Form${tag}`, visibility: 'private' })).status).toBe(409);
});

test('sag tik menusu: sahip yeniden adlandirir, aciklama degistirir, adini yazip siler; uye menu gormez', async ({ browser }) => {
  const tag = uid();
  const owner = await signIn(browser, `Sahip${tag}`, '/');
  const id = await create(owner, `Menu${tag}`, 'private');
  const member = await signIn(browser, `Uye${tag}`, '/');
  const inv = await invitePath(owner, id, 'editor');
  expect((await api(member, 'POST', `/api/invites/${inv.replace('/join/', '')}/accept`)).status).toBeLessThan(300);

  // uye: kendi menumuz acilir ama Rename/Delete yok (ayrintisi contextMenu.spec.ts'te)
  await member.reload();
  const mcard = member.getByTestId('project-card').filter({ hasText: `Menu${tag}` });
  await expect(mcard).toHaveCount(1);
  await mcard.click({ button: 'right' });
  await expect(member.getByRole('menu')).toHaveCount(1);
  await expect(member.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);
  await member.keyboard.press('Escape');
  expect((await api(member, 'PATCH', `/api/p/${id}`, { name: 'olmaz' })).status).toBe(403);
  expect((await api(member, 'DELETE', `/api/p/${id}`)).status).toBe(403);

  await owner.reload();
  const card = () => owner.getByTestId('project-card').filter({ hasText: `Yeni${tag}` });
  const first = owner.getByTestId('project-card').filter({ hasText: `Menu${tag}` });
  await first.click({ button: 'right' });
  const menu = owner.getByRole('menu', { name: `Menu${tag} actions` });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Open' })).toBeFocused();
  await owner.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await first.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Rename' }).click();
  const name = owner.getByRole('dialog').getByLabel('Name');
  await expect(name).toBeFocused();
  await name.fill(`Yeni${tag}`);
  await owner.getByRole('button', { name: 'Save' }).click();
  await expect(card()).toHaveCount(1);

  await card().click({ button: 'right' });
  await owner.getByRole('menuitem', { name: 'Edit description' }).click();
  await owner.getByRole('dialog').getByLabel('Description').fill('degisen aciklama');
  await owner.getByRole('button', { name: 'Save' }).click();
  await expect(card()).toContainText('degisen aciklama');
  expect((await api<{ name: string; description: string }>(owner, 'GET', `/api/p/${id}`)).body).toMatchObject({ name: `Yeni${tag}`, description: 'degisen aciklama' });

  await card().click({ button: 'right' });
  await owner.getByRole('menuitem', { name: 'Delete project' }).click();
  const confirm = owner.getByRole('alertdialog').getByRole('button', { name: 'Delete project' });
  await expect(confirm).toBeDisabled();
  await owner.getByLabel('Type the project name to confirm').fill('yanlis');
  await expect(confirm).toBeDisabled();
  await owner.getByLabel('Type the project name to confirm').fill(`Yeni${tag}`);
  await confirm.click();
  await expect(card()).toHaveCount(0);
  expect((await api(owner, 'GET', `/api/p/${id}`)).status).toBe(404);
});

test('silinen ana pano geri gelmez, /api/home kendiliğinden pano kurmaz', async ({ browser }) => {
  const a = await signIn(browser, `Sil${uid()}`);
  const proj = await create(a, `Tek${uid()}`, 'private');
  // "My board" kurulmaz: ana pano uçu mevcut projenin kök panosuna düşer.
  const home = await api<{ id: string }>(a, 'POST', '/api/home');
  expect(home.status).toBe(200);
  expect(home.body.id).toBe(proj);
  expect((await api(a, 'DELETE', `/api/p/${proj}`)).status).toBe(200);
  expect((await api(a, 'POST', '/api/home')).status).toBe(404);
  await a.goto('/pano');
  await expect(a.getByText('My board')).toHaveCount(0);
  expect((await api<{ projects: unknown[] }>(a, 'GET', '/api/projects?mine=1')).body.projects).toHaveLength(0);
});
