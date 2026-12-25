import { expect } from '@playwright/test';
import { test } from './test';

import { joinAs, homeId, open, serverCards } from './login';

test('iki sekme: kart olustur, yaz, tasi, sil, imlec, kalicilik', async ({ browser }) => {
  const tag = Date.now().toString(36); // aynı ad aynı pano: başka spec'in kartları karışmasın
  const a = await open(browser, `Ayse-${tag}`);
  const id = await homeId(a);
  const b = await joinAs(browser, `Burak-${tag}`, a, id);
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();

  // Ayse not ekler ve yazar; Burak canlı görür.
  await a.getByRole('button', { name: 'Note' }).click();
  await a.locator('.tiptap, textarea').first().click();
  await a.keyboard.type('merhaba pano');
  await expect(b.getByText('merhaba pano')).toBeVisible({ timeout: 10_000 });

  // Burak aynı kartı sürükler; Ayse'de konum değişir.
  const cardA = a.locator('.react-flow__node').first();
  const cardB = b.locator('.react-flow__node').first();
  const before = await cardA.boundingBox();
  const box = (await cardB.boundingBox())!;
  await b.mouse.move(box.x + box.width / 2, box.y + 4);
  await b.mouse.down();
  await b.mouse.move(box.x + box.width / 2 + 160, box.y + 124, { steps: 8 });
  await b.mouse.up();
  await expect.poll(async () => (await cardA.boundingBox())?.x ?? 0, { timeout: 10_000 }).toBeGreaterThan((before?.x ?? 0) + 100);

  // Burak "Link" ve "To-do" ekler (kart türleri); sunucuda görünür.
  await b.getByRole('button', { name: 'Back' }).or(b.getByRole('button', { name: 'Geri', exact: true })).first().click().catch(() => undefined);
  await b.getByRole('button', { name: 'Link' }).first().click();
  await expect.poll(async () => (await serverCards(a, id)).map((c) => c.kind).sort(), { timeout: 10_000 }).toEqual(['link', 'note']);

  // İmleç: Ayse fareyi oynatır, Burak ekranında adı görünür.
  await a.mouse.move(500, 300);
  await a.mouse.move(520, 320, { steps: 5 });
  await expect(b.getByText('Ayse').first()).toBeVisible({ timeout: 10_000 });

  // Kalıcılık: sayfayı yenile, kartlar yerinde.
  await a.reload();
  await expect(a.getByText('merhaba pano')).toBeVisible({ timeout: 10_000 });
  expect(await a.locator('.react-flow__node').count()).toBe(2);

  // Silme: Ayse notu seçip Delete; Burak'ta kaybolur.
  await a.locator('.react-flow__node', { hasText: 'merhaba pano' }).click({ position: { x: 5, y: 5 } });
  await a.keyboard.press('Delete');
  await expect(b.getByText('merhaba pano')).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(async () => (await serverCards(a, id)).map((c) => c.kind), { timeout: 10_000 }).toEqual(['link']);
});

test('kopunca yazilan sonradan gider (cevrimdisi)', async ({ browser }) => {
  const a = await open(browser, 'Cem');
  const id = await homeId(a);
  const b = await joinAs(browser, 'Deniz', a, id);
  await a.context().setOffline(true);
  await a.getByRole('button', { name: 'Note' }).click();
  await a.locator('.tiptap, textarea').first().click();
  await a.keyboard.type('cevrimdisi yazi');
  await a.waitForTimeout(800);
  await expect(b.getByText('cevrimdisi yazi')).toHaveCount(0);
  await a.context().setOffline(false);
  await expect(b.getByText('cevrimdisi yazi')).toBeVisible({ timeout: 30_000 });
});
