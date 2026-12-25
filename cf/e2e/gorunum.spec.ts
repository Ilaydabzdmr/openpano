import { expect } from '@playwright/test';
import { test } from './test';

import { api } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);

test('profil > görünüm: seçim anında uygulanır, hesapta kalır, başka oturumda gelir', async ({ browser }) => {
  const name = `gorunum-${uid()}`;
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('/giris?sonra=%2Fprofil');
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: /Enter/ }).click();
  const html = page.locator('html');
  await expect(page.getByTestId('gorunum')).toBeVisible();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).toHaveAttribute('data-accent', 'lime');

  await page.getByTestId('tema-light').click();
  await page.getByTestId('vurgu-pink').click();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(html).toHaveAttribute('data-accent', 'pink');
  await expect(page.getByText('Saved to your account', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('pano.prefs'))).toContain('pink');

  // Sunucu tercihi tutuyor; kötü değer reddedilir
  const got = await api<{ theme: string; accent: string }>(page, 'GET', '/api/me/prefs');
  expect(got.body).toEqual({ theme: 'light', accent: 'pink' });
  expect((await api(page, 'PUT', '/api/me/prefs', { theme: 'neon' })).status).toBe(400);
  expect((await api(page, 'PUT', '/api/me/prefs', { accent: 'url(x)' })).status).toBe(400);

  // Yenileyince ilk boyamada aynı (önbellek), önbellek silinse bile hesaptan gelir
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await page.evaluate(() => localStorage.removeItem('pano.prefs'));
  await page.reload();
  await expect(html).toHaveAttribute('data-accent', 'pink');

  // Girişsiz uç yok
  const anon = await (await browser.newContext()).newPage();
  await anon.goto('/');
  expect((await anon.request.get('/api/me/prefs')).status()).toBe(401);
  await ctx.close();
});
