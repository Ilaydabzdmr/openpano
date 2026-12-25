import { expect } from '@playwright/test';
import { test } from './test';

import { api, homeId, open, rawSend, stamp } from './login';

const SHOTS = process.env.SHOTS_DIR;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4285F4"/><stop offset="1" stop-color="#34A853"/></linearGradient></defs><rect width="640" height="320" fill="url(#g)"/></svg>`;

test('bağlantı kartı önizleme: görsel, site adı, altı çizili başlık', async ({ browser }) => {
  const page = await open(browser, 'Onizleme');
  await page.route('**/api/preview*', (route) =>
    route.fulfill({ json: { preview: { title: 'How the board works', site: 'openpano', description: 'Ortak pano', image: 'https://cdn.example.com/kapak.svg' } } }),
  );
  await page.route('https://cdn.example.com/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: svg }));
  const id = await homeId(page);
  await rawSend(page, id, [
    { type: 'card.create', id: 'lnk1', kind: 'link', fields: { pos: { x: 260, y: 200 }, size: { w: 320 }, 'd.url': 'https://example.com/yazi', 'd.title': '' }, stamp: stamp(0) },
  ]);
  await page.reload();
  const card = page.locator('a', { hasText: 'How the board works' });
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card).toHaveCSS('text-decoration-line', 'underline');
  const img = page.locator('img[referrerpolicy="no-referrer"]').first();
  await expect(img).toHaveAttribute('src', 'https://cdn.example.com/kapak.svg');
  await expect(page.getByText('openpano', { exact: true }).first()).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/onizleme.png` });
});

test('önizleme ucu: girişsiz 401, özel adres 400', async ({ browser }) => {
  const page = await open(browser, 'Onizleme2');
  const bad = await api(page, 'GET', `/api/preview?url=${encodeURIComponent('http://169.254.169.254/latest/meta-data')}`);
  expect(bad.status).toBe(400);
  const none = await page.evaluate(async () => (await fetch('/api/preview?url=https%3A%2F%2Fexample.com')).status);
  expect(none).toBe(401);
});

test('mobil girişsiz başlık: Giriş yap ve Kayıt ol 360px içine sığar', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 700 } });
  const page = await ctx.newPage();
  await page.goto('/');
  const signup = page.getByRole('link', { name: 'Sign up' }).first();
  await expect(signup).toBeVisible();
  await expect(page.getByRole('link', { name: 'Log in' }).first()).toBeVisible();
  const box = (await signup.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/mobil2.png` });
});
