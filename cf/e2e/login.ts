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
      .map(([id, c]) => ({ id, kind: c.kind, fields: Object.fromEntries(Object.entries(c.fields).map(([k, f]) => [k.replace(/^d\./, ''), f.v])) }));
  }, boardId);

export const homeId = (page: Page) =>
  page.evaluate(async () => {
    const res = await fetch('/api/home', { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('pano.token')}` } });
    return ((await res.json()) as { id: string }).id;
  });

/**
 * Sayfada ham bir WebSocket istemcisi açar (arayüzü atlayıp doğrudan op yollar). Yarış denemeleri için:
 * damgaları biz seçeriz, böylece "kim önce yazdı" belli olur.
 */
export const rawSend = (page: Page, boardId: string, ops: unknown[]) =>
  page.evaluate(
    ({ id, ops }) =>
      new Promise<string[]>((resolve, reject) => {
        const token = localStorage.getItem('pano.token');
        const ws = new WebSocket(`ws://${location.host}/api/boards/${id}/ws`, ['pano.v1', `bearer.${token}`]);
        const seen: string[] = [];
        ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: 1, client: 'rawc', since: null }));
        ws.onmessage = (e) => {
          const m = JSON.parse(String(e.data));
          seen.push(m.t);
          if (m.t === 'sync') ws.send(JSON.stringify({ t: 'txn', cs: Date.now(), ops }));
          if (m.t === 'commit' || m.t === 'reject' || m.t === 'error' || m.t === 'ack') {
            ws.close();
            resolve(seen.concat(m.reason ?? []));
          }
        };
        ws.onerror = () => reject(new Error('ws error'));
        setTimeout(() => reject(new Error('ws timeout')), 10_000);
      }),
    { id: boardId, ops },
  );

/** Doğrudan op damgası: duvar saati (ms) + sayaç + düğüm. */
export const stamp = (offsetMs: number, node = 'rawc') => `${String(Date.now() + offsetMs).padStart(15, '0')}.0000.${node}`;
