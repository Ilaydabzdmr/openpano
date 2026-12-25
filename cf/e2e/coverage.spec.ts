import { expect } from '@playwright/test';
import { test } from './test';

import { joinAs, homeId, open, rawSend, serverCards, stamp } from './login';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('silme ile duzenleme yarisinda kart geri gelmez (mezar tasi)', async ({ browser }) => {
  const a = await open(browser, 'Ela');
  const id = await homeId(a);
  const b = await joinAs(browser, 'Fatih', a, id);
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();

  const t0 = stamp(-3000);
  await rawSend(a, id, [{ type: 'card.create', id: 'yaris1', kind: 'note', fields: { pos: { x: 100, y: 100 }, size: { w: 240 }, 'd.text': 'ilk metin' }, stamp: t0 }]);
  await expect(b.locator('.react-flow__node')).toHaveCount(1, { timeout: 10_000 });

  // Silme (t=+1s) önce gelir; daha ESKİ damgalı düzenleme (t=-1s) sonradan ulaşır -> kart geri gelmemeli.
  await rawSend(a, id, [{ type: 'card.delete', id: 'yaris1', stamp: stamp(1000) }]);
  await expect(b.locator('.react-flow__node')).toHaveCount(0, { timeout: 10_000 });
  await rawSend(b, id, [{ type: 'card.set', id: 'yaris1', fields: { 'd.text': 'gec gelen duzenleme' }, stamp: stamp(-1000) }]);
  // Silmeden SONRA damgalı düzenleme de kartı diriltmez (yalnız yeni create diriltir).
  await rawSend(b, id, [{ type: 'card.set', id: 'yaris1', fields: { 'd.text': 'silinmisi duzenle' }, stamp: stamp(2000) }]);

  await a.waitForTimeout(500);
  await expect(a.locator('.react-flow__node')).toHaveCount(0);
  await expect(b.locator('.react-flow__node')).toHaveCount(0);
  expect(await serverCards(a, id)).toEqual([]);

  // Yeniden yüklemede de mezar taşı durur (DO SQLite'ta).
  await a.reload();
  await expect(a.getByLabel('Add card')).toBeVisible();
  expect(await a.locator('.react-flow__node').count()).toBe(0);
});

test('sayfa yenilenince durum kalir; uc kart turu ve metin', async ({ browser }) => {
  const a = await open(browser, 'Gul');
  const id = await homeId(a);
  await a.getByRole('button', { name: 'Note' }).click();
  await a.locator('.tiptap, textarea').first().click();
  await a.keyboard.type('kalici metin');
  await expect.poll(async () => JSON.stringify(await serverCards(a, id)), { timeout: 10_000 }).toContain('kalici metin');
  await a.reload();
  await expect(a.getByText('kalici metin')).toBeVisible({ timeout: 10_000 });
  // Yeni bir bağlam (temiz tarayıcı) aynı durumu sunucudan alır.
  const c = await joinAs(browser, 'Hakan', a, id);
  await expect(c.getByText('kalici metin')).toBeVisible({ timeout: 10_000 });
});

test('gorsel ve dosya R2ye yuklenir, geri okunur, baska sekmede gorunur', async ({ browser }) => {
  const a = await open(browser, 'Ipek');
  const id = await homeId(a);
  const b = await joinAs(browser, 'Jale', a, id);
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();

  await a.locator('input[type=file][accept^="image"]').setInputFiles({ name: 'nokta.png', mimeType: 'image/png', buffer: PNG });
  await expect.poll(async () => String((await serverCards(a, id)).find((c) => c.kind === 'image')?.fields.url), { timeout: 15_000 }).toMatch(/^\/api\/files\//);
  const image = (await serverCards(a, id)).find((c) => c.kind === 'image')!;
  const url = String(image.fields.url);
  expect(url).toMatch(/^\/api\/files\/([0-9a-f-]{36}|[0-9a-f]{64})$/);

  // R2'den geri oku: gövde ve içerik türü aynı; oturumsuz da okunur (<img> başlık gönderemez).
  const got = await a.request.get(url);
  expect(got.status()).toBe(200);
  expect(got.headers()['content-type']).toBe('image/png');
  expect(Buffer.from(await got.body()).equals(PNG)).toBe(true);
  await expect(b.locator(`img[src="${url}"]`)).toBeVisible({ timeout: 10_000 });
  expect(await b.locator(`img[src="${url}"]`).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);

  // Görsel olmayan dosya: file kartı.
  const data = Buffer.from('R2 deneme icerigi\n');
  await a.locator('input[type=file]:not([accept])').first().setInputFiles({ name: 'not.txt', mimeType: 'text/plain', buffer: data });
  await expect.poll(async () => String((await serverCards(a, id)).find((c) => c.kind === 'file')?.fields.url), { timeout: 15_000 }).toMatch(/^\/api\/files\//);
  const file = (await serverCards(a, id)).find((c) => c.kind === 'file')!;
  const back = await a.request.get(String(file.fields.url));
  expect(await back.text()).toBe('R2 deneme icerigi\n');
  expect(file.fields.name).toBe('not.txt');
  const missing = await a.request.get('/api/files/00000000-0000-0000-0000-000000000000');
  expect(missing.status()).toBe(404);
});
