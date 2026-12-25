import { expect } from '@playwright/test';
import { test } from './test';

import { api, homeId, joinAs, open, rawSendTo, stamp } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);

test('baskasinin projesine sag tik: kendi menu, sahip ve uyeler, Rename/Delete yok; uye olmayan listeyi goremez', async ({ browser }) => {
  const ownerName = `Sahip${uid()}`;
  const a = await open(browser, ownerName);
  const id = await homeId(a);
  const memberName = `Uye${uid()}`;
  const b = await joinAs(browser, memberName, a, id);

  // Uye ana sayfada: proje karti
  await b.goto('/');
  const card = b.locator('a[href^="/p/"]').first();
  await expect(card).toBeVisible({ timeout: 10_000 });
  await card.click({ button: 'right' });
  const menu = b.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId('menu-people')).toContainText(ownerName);
  await expect(menu.getByTestId('menu-people')).toContainText(memberName);
  await expect(menu.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Delete project' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Leave project' })).toBeVisible();
  await b.keyboard.press('Escape');

  // Sahip: Rename/Delete var
  await a.goto('/');
  await a.locator('a[href^="/p/"]').first().click({ button: 'right' });
  await expect(a.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await expect(a.getByRole('menuitem', { name: 'Delete project' })).toBeVisible();
  await a.keyboard.press('Escape');

  // Proje sayfasi, pano karti
  await b.goto(`/p/${id}`);
  await b.getByTestId('board-card').first().click({ button: 'right' });
  const bm = b.getByTestId('board-menu');
  await expect(bm).toBeVisible();
  await expect(bm.getByTestId('menu-people')).toContainText(ownerName);
  await expect(bm.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);
  await a.goto(`/p/${id}`);
  await a.getByTestId('board-card').first().click({ button: 'right' });
  await expect(a.getByTestId('board-menu').getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await expect(a.getByTestId('board-menu').getByRole('menuitem', { name: /Delete/ })).toBeVisible();

  // Uye olmayan: sunucu uye listesini vermez
  const x = await open(browser, `Yabanci${uid()}`);
  expect([403, 404]).toContain((await api(x, 'GET', `/api/p/${id}/members`)).status);
  expect((await api(a, 'GET', `/api/p/${id}/members`)).status).toBe(200);

  // Uye projeden ayrilir
  await b.goto('/');
  await b.locator('a[href^="/p/"]').first().click({ button: 'right' });
  await b.getByRole('menuitem', { name: 'Leave project' }).click();
  await expect(b.locator('a[href^="/p/"]')).toHaveCount(0, { timeout: 10_000 });
});

test('acik proje: yabanci de sahibi ve uyeleri gorur (yalniz ad + rol), kapali projede gormez; Explore kartinda kendi menu', async ({ browser }) => {
  const ownerName = `Sahip${uid()}`;
  const a = await open(browser, ownerName);
  const name = `Acik${uid()}`;
  const made = await api<{ id: string }>(a, 'POST', '/api/projects', { name, description: 'x', visibility: 'public' });
  const priv = await api<{ id: string }>(a, 'POST', '/api/projects', { name: `Kapali${uid()}`, description: 'x', visibility: 'private' });
  const x = await open(browser, `Yabanci${uid()}`);

  const pub = await api<{ role: string | null; members: Record<string, unknown>[] }>(x, 'GET', `/api/p/${made.body.id}/members`);
  expect(pub.status).toBe(200);
  expect(pub.body.members.map((m) => m.name)).toContain(ownerName);
  // yalniz ad + rol: e-posta, ekleyen vb. yok
  for (const m of pub.body.members) expect(Object.keys(m).sort()).toEqual(['name', 'role', 'userId']);
  expect([403, 404]).toContain((await api(x, 'GET', `/api/p/${priv.body.id}/members`)).status);

  // Explore karti: tarayici menusu degil, bizim menu; Rename/Delete yok
  await x.goto('/');
  const card = x.getByTestId('project-card').filter({ hasText: name });
  await expect(card).toBeVisible({ timeout: 10_000 });
  await card.click({ button: 'right' });
  const menu = x.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Open' })).toBeVisible();
  await expect(menu.getByTestId('menu-people')).toContainText(ownerName);
  await expect(menu.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Delete project' })).toHaveCount(0);
});

test('proje sayfasinda alt pano kartinda sag tik: Delete board panoyu siler', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  const child = `kid${uid()}`;
  expect((await api(a, 'POST', '/api/boards', { id: child, parentId: id, title: 'Silinecek' })).status).toBeLessThan(300);
  await a.goto(`/p/${id}`);
  const card = a.getByTestId('board-card').filter({ hasText: 'Silinecek' });
  await expect(card).toBeVisible({ timeout: 10_000 });
  // Tarayici confirm() penceresi bazi ortamlarda sessizce kapali: onay sayfanin kendi penceresinde.
  a.on('dialog', (d) => void d.dismiss());
  await card.click({ button: 'right' });
  await a.getByTestId('board-menu').getByRole('menuitem', { name: 'Delete board' }).click();
  const confirm = a.getByRole('alertdialog');
  await expect(confirm).toContainText('Silinecek');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toBeVisible();
  await card.click({ button: 'right' });
  await a.getByTestId('board-menu').getByRole('menuitem', { name: 'Delete board' }).click();
  await a.getByRole('alertdialog').getByRole('button', { name: 'Delete board' }).click();
  await expect(a.getByTestId('board-card').filter({ hasText: 'Silinecek' })).toHaveCount(0, { timeout: 10_000 });
  expect((await api(a, 'GET', `/api/boards/${child}`)).status).toBe(404);
});

test('panodaki karta sag tik: Edit ve Delete; izleyicide ikisi de yok', async ({ browser }) => {
  const tag = Math.random().toString(36).slice(2, 7);
  const owner = await open(browser, `Edit${tag}`);
  const id = await homeId(owner);
  const mk = (cid: string, kind: string, x: number, off: number, fields: Record<string, unknown> = {}) => ({
    type: 'card.create', id: cid, kind, fields: { pos: { x, y: 200 }, size: { w: 200 }, ...fields }, stamp: stamp(off),
  });
  expect(await rawSendTo(owner, id, 'main', [mk(`n${tag}`, 'note', 100, 0, { 'd.text': 'merhaba' }), mk(`h${tag}`, 'heading', 400, 1, { 'd.text': 'baslik' }), mk(`s${tag}`, 'swatch', 700, 2, { 'd.hex': '#ff0000', 'd.name': 'kirmizi' })])).toBe('commit');
  const card = owner.locator(`[data-id="n${tag}"]`);
  await expect(card).toBeVisible();
  await card.click({ button: 'right' });
  await owner.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(card.locator('[contenteditable="true"]')).toBeVisible();
  await owner.keyboard.type('yazildi');
  await owner.keyboard.press('Escape');
  await expect(card.locator('[contenteditable="true"]')).toHaveCount(0);
  // her tur kartta menude Edit var
  for (const k of ['h', 's']) {
    await owner.locator(`[data-id="${k}${tag}"]`).click({ button: 'right' });
    await expect(owner.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
    await owner.keyboard.press('Escape');
  }
  const heading = owner.locator(`[data-id="h${tag}"]`);
  await heading.click({ button: 'right' });
  await owner.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(heading.locator('[contenteditable="true"]')).toBeVisible();
  await owner.keyboard.type('yazildi');

  // izleyici: menu acilir (kart bilgisi) ama Edit yok
  const viewer = await joinAs(browser, `Izle${tag}`, owner, id, 'viewer');
  await viewer.goto(`/pano/${id}`);
  const vc = viewer.locator(`[data-id="s${tag}"]`);
  await expect(vc).toBeVisible();
  await vc.click({ button: 'right' });
  await expect(viewer.getByRole('dialog', { name: 'Card details' })).toBeVisible();
  await expect(viewer.getByRole('menuitem', { name: 'Edit' })).toHaveCount(0);
  await expect(viewer.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
  await viewer.keyboard.press('Escape');

  // sahip: sag tik > Delete karti siler; izleyicide de kaybolur, yenileyince geri gelmez
  await owner.locator(`[data-id="s${tag}"]`).click({ button: 'right' });
  await owner.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(owner.locator(`[data-id="s${tag}"]`)).toHaveCount(0);
  await expect(vc).toHaveCount(0, { timeout: 10_000 });
  await owner.waitForTimeout(1500);
  await owner.goto(`/pano/${id}`);
  await expect(owner.locator(`[data-id="h${tag}"]`)).toBeVisible();
  await expect(owner.locator(`[data-id="s${tag}"]`)).toHaveCount(0);
});
