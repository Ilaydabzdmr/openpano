import { expect } from '@playwright/test';
import { test } from './test';

import { api, homeId, invitePath, joinAs, open, rawSendTo, stamp } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);
const card = (id: string, text: string) => ({ type: 'card.create', id, kind: 'note', fields: { pos: { x: 100, y: 100 }, size: { w: 240 }, 'd.text': text }, stamp: stamp(0) });

test('duzenleyen davetle girer, canli yazar; izleyenin yazisi reddedilir', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  const b = await joinAs(browser, `Duzenleyen${uid()}`, a, id);
  await expect(b).toHaveURL(new RegExp(`/pano/${id}$`));

  expect(await rawSendTo(b, id, 'main', [card('dz1', 'ikinci kullanici')])).toBe('commit');
  await expect(a.locator('.react-flow__node')).toHaveCount(1, { timeout: 10_000 });

  const path = await invitePath(a, id, 'viewer');
  const v = await open(browser, `Izleyen${uid()}`, path);
  await expect(v.getByText('You can only read this board')).toBeVisible({ timeout: 10_000 });
  expect(await rawSendTo(v, id, 'main', [card('iz1', 'yetkisiz')])).toMatch(/^reject: read only/);
  await expect(a.locator('.react-flow__node')).toHaveCount(1);
});

test('uye olmayan 404 alir; iptal ve kullanim sinirli davet 410 verir', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  const x = await open(browser, `Yabanci${uid()}`);
  expect((await api(x, 'GET', `/api/boards/${id}`)).status).toBe(404);

  const once = await invitePath(a, id, 'editor', { maxUses: 1 });
  const tok = once.replace('/join/', '');
  expect((await api(x, 'POST', `/api/invites/${tok}/accept`)).status).toBe(200);
  const y = await open(browser, `Gec${uid()}`);
  expect((await api(y, 'POST', `/api/invites/${tok}/accept`)).status).toBe(410);

  const revoked = await invitePath(a, id, 'editor');
  const list = await api<{ id: string; state: string }[]>(a, 'GET', `/api/p/${id}/invites`);
  expect(list.status).toBe(200);
  for (const i of list.body) if (i.state === 'active') await api(a, 'DELETE', `/api/p/${id}/invites/${i.id}`);
  expect((await api(y, 'POST', `/api/invites/${revoked.replace('/join/', '')}/accept`)).status).toBe(410);
  expect((await api(y, 'POST', `/api/invites/yok.yok/accept`)).status).toBe(404);
  // Sayfa da hatayi gosterir
  await y.goto(revoked);
  await expect(y.getByRole('alert')).toContainText('invite link');
});

test('rol degisikligi ve cikarma aninda isler; yonetici sahibi cikaramaz', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  const b = await joinAs(browser, `Uye${uid()}`, a, id);
  const me = await api<{ members: { userId: string; role: string }[] }>(a, 'GET', `/api/p/${id}/members`);
  const owner = me.body.members.find((m) => m.role === 'owner')!.userId;
  const member = me.body.members.find((m) => m.role === 'editor')!.userId;

  expect((await api(a, 'PATCH', `/api/p/${id}/members/${member}`, { role: 'viewer' })).status).toBe(200);
  await expect(b.getByText('You can only read this board')).toBeVisible({ timeout: 10_000 });
  expect(await rawSendTo(b, id, 'main', [card('rd1', 'artik yok')])).toMatch(/^reject: read only/);

  expect((await api(a, 'PATCH', `/api/p/${id}/members/${member}`, { role: 'maintainer' })).status).toBe(200);
  expect((await api(b, 'DELETE', `/api/p/${id}/members/${owner}`)).status).toBe(403);

  expect((await api(a, 'DELETE', `/api/p/${id}/members/${member}`)).status).toBe(200);
  await expect(b.getByRole('alertdialog')).toContainText('removed from this project', { timeout: 10_000 });
  expect((await api(b, 'GET', `/api/boards/${id}`)).status).toBe(404);
});

test('paylas paneli: baglanti olusur, uye listelenir, e-posta kutusu kapali', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  await a.getByRole('button', { name: 'Share' }).click();
  const panel = a.getByLabel('Share', { exact: true }).last();
  await expect(a.getByTestId('member')).toHaveCount(1);
  await expect(a.getByLabel('Email invite')).toBeDisabled();
  await a.getByRole('button', { name: 'Create' }).click();
  await expect(a.getByLabel('Invite link')).toHaveValue(/\/join\//);
  void panel;
});
