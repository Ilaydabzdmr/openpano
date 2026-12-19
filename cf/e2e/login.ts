import { expect, type Browser, type Page } from '@playwright/test';

/** Yeni bağlam açar, dev girişi yapar, ana panoya düşer. */
export const open = async (browser: Browser, name: string, path = '/pano'): Promise<Page> => {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(path);
  await page.getByLabel('Adın').fill(name);
  await page.getByRole('button', { name: /Gir/ }).click();
  await expect(page.getByLabel('Kart ekle')).toBeVisible();
  return page;
};

/** Panonun sunucudaki güncel hâli (kart sayısı, alanlar). */
export const serverCards = async (page: Page, boardId: string) =>
  page.evaluate(async (id) => {
    const res = await fetch(`/api/boards/${id}`, { headers: { Authorization: `Bearer ${localStorage.getItem('pano.token')}` } });
    const { state } = (await res.json()) as { state: { cards: Record<string, { kind: string; deleted: string | null; created: string; fields: Record<string, { v: unknown }> }> } };
    return Object.entries(state.cards)
      .filter(([, c]) => c.deleted === null || c.created > c.deleted)
      .map(([id, c]) => ({ id, kind: c.kind, fields: Object.fromEntries(Object.entries(c.fields).map(([k, f]) => [k, f.v])) }));
  }, boardId);

export const homeId = (page: Page) =>
  page.evaluate(async () => {
    const res = await fetch('/api/home', { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('pano.token')}` } });
    return ((await res.json()) as { id: string }).id;
  });
