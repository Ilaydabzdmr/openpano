import { expect, type Page } from '@playwright/test';
import { test } from './test';

import { joinAs, api, homeId, open, serverCards } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);
const edit = async (page: Page, text: string) => {
  const note = page.locator('.react-flow__node').first();
  await note.dblclick();
  await expect(note.locator('.tiptap')).toBeFocused(); // odak bir kare sonra gelir; önce basılan tuşlar boşa gider
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
};
const body = (page: Page) => page.locator('.react-flow__node .tiptap').first();
const yLists = async (page: Page, id: string) => {
  const r = await api(page, 'GET', `/api/boards/${id}`);
  return Object.values<any>(r.body.state.cards).map((c) => c.y?.text?.length ?? 0);
};

test('iki sekme ayni notu ayni anda yazar (Yjs birlesir), yenileyince kalir', async ({ browser }) => {
  const a = await open(browser, `Ayse${uid()}`);
  const id = await homeId(a);
  const b = await joinAs(browser, `Burak${uid()}`, a, id);
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();

  await a.getByRole('button', { name: 'Note' }).click();
  await a.locator('.tiptap').first().click();
  await a.keyboard.type('merhaba');
  await expect(body(b)).toContainText('merhaba', { timeout: 10_000 });

  // Aynı anda iki yerden yaz: ikisi de kalır (LWW tüm metni ezerdi).
  await Promise.all([edit(a, ' ayse'), edit(b, ' burak')]);
  for (const p of [a, b]) {
    await expect(body(p)).toContainText('ayse', { timeout: 10_000 });
    await expect(body(p)).toContainText('burak', { timeout: 10_000 });
  }
  expect(await body(a).innerText()).toBe(await body(b).innerText());
  await expect.poll(async () => Math.max(...(await yLists(a, id))), { timeout: 10_000 }).toBeGreaterThan(0);

  await a.reload();
  await expect(body(a)).toContainText('ayse', { timeout: 10_000 });
  await expect(body(a)).toContainText('burak');
});

test('geri donunce Yjs sifirlanir; acik sekmeler eski metni gorur ve yazmaya devam eder', async ({ browser }) => {
  const a = await open(browser, `Ayse${uid()}`);
  const id = await homeId(a);
  const b = await joinAs(browser, `Burak${uid()}`, a, id);
  await api(a, 'PATCH', `/api/p/${id}`, { protectMain: false }); // katilim korumayi acar; bu test ana dala dogrudan yazar
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();

  await a.getByRole('button', { name: 'Note' }).click();
  await a.locator('.tiptap').first().click();
  await a.keyboard.type('birinci');
  await expect(body(b)).toContainText('birinci', { timeout: 10_000 });
  await expect(a.getByText('Saved', { exact: true })).toBeVisible();
  const c1 = await api(a, 'POST', `/api/boards/${id}/vc/commit`, { message: 'birinci' });
  expect(c1.status).toBe(200);

  await edit(a, ' ikinci');
  await expect(body(b)).toContainText('ikinci', { timeout: 10_000 });
  await expect(a.getByText('Saved', { exact: true })).toBeVisible();

  const rv = await api(a, 'POST', `/api/boards/${id}/vc/revert`, { to: c1.body.hash });
  expect(rv.status).toBe(200);
  for (const p of [a, b]) {
    await expect(body(p)).toContainText('birinci', { timeout: 10_000 });
    await expect(body(p)).not.toContainText('ikinci', { timeout: 10_000 });
  }
  // Sıfırlamadan sonra da ortak yazım çalışır.
  await edit(b, ' uc');
  await expect(body(a)).toContainText('birinci uc', { timeout: 10_000 });
  await a.reload();
  await expect(body(a)).toContainText('birinci uc', { timeout: 10_000 });
  await expect(body(a)).not.toContainText('ikinci');
});

test('Gecmis paneli: kaydet, yenileyince kalir, dal ac, geri don', async ({ browser }) => {
  const a = await open(browser, `Ayse${uid()}`);
  const id = await homeId(a);
  const b = await joinAs(browser, `Burak${uid()}`, a, id);
  await api(a, 'PATCH', `/api/p/${id}`, { protectMain: false }); // katilim korumayi acar; bu test ana dala dogrudan yazar
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();

  await a.getByRole('button', { name: 'Note' }).click();
  await a.locator('.tiptap').first().click();
  await a.keyboard.type('ilk not');
  await expect.poll(async () => (await serverCards(a, id)).length, { timeout: 10_000 }).toBe(1);
  await a.getByRole('button', { name: /^History/ }).click();
  await a.getByLabel('Version message').fill('ilk kayit');
  await a.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(a.getByText('Version saved.')).toBeVisible();
  await expect(a.locator('ol li', { hasText: 'ilk kayit' })).toBeVisible();

  // Diğer sekmede panel açıksa yeni commit canlı düşer.
  await b.getByRole('button', { name: /^History/ }).click();
  await expect(b.locator('ol li', { hasText: 'ilk kayit' })).toBeVisible({ timeout: 10_000 });

  // Sayfa yenilenince geçmiş duruyor.
  await a.reload();
  await a.getByRole('button', { name: /^History/ }).click();
  await expect(a.locator('ol li', { hasText: 'ilk kayit' })).toBeVisible();

  // Dal aç: dalda ikinci bir kart; ana pano etkilenmez.
  await a.getByLabel('New branch name').fill('deneme');
  await a.getByRole('button', { name: 'Create branch' }).click();
  await expect(a).toHaveURL(/dal=deneme/);
  await expect(a.getByText('You are on branch')).toBeVisible();
  await a.getByRole('button', { name: 'To-do' }).first().click();
  await expect.poll(() => a.locator('.react-flow__node').count()).toBe(2);
  await expect(b.locator('.react-flow__node')).toHaveCount(1);

  // Geri dön: ana panoda panel > "Bu hâle dön".
  await a.getByRole('button', { name: 'Back to Main' }).click();
  await a.getByRole('button', { name: /^History/ }).click();
  await a.locator('ol li', { hasText: 'ilk kayit' }).getByRole('button', { name: 'Restore this version' }).click();
  await expect(a.getByText('Restored.')).toBeVisible();
  await expect(a.locator('ol li', { hasText: 'Restored: ilk kayit' })).toBeVisible();
});
