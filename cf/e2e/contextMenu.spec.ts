import { expect, test } from '@playwright/test';

import { api, homeId, joinAs, open } from './login';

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
