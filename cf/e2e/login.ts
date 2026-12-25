import { expect, type Browser, type Page } from '@playwright/test';

/** Yeni bağlam açar, dev girişi yapar, ana panoya düşer. */
export const open = async (browser: Browser, name: string, path = '/pano'): Promise<Page> => {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(path);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: /Enter/ }).click();
  if (path === '/pano') {
    // Ana pano artık kendiliğinden kurulmaz: testler için açıkça kurulur.
    await expect(page.getByLabel('Your name')).toHaveCount(0);
    await homeId(page);
    await page.goto('/pano');
  }
  await expect(page.getByLabel('Add card')).toBeVisible();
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
    const res = await fetch('/api/home?create=1', { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('pano.token')}` } });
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

/** REST çağrısı (jetonlu). */
export const api = <T = any>(page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, { method, headers: { Authorization: `Bearer ${localStorage.getItem('pano.token')}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: (await res.json().catch(() => null)) as T };
    },
    { method, path, body },
  );

/** Belirli bir dala ham txn yollar (sunucudan commit ya da reject gelene kadar bekler). */
export const rawSendTo = (page: Page, boardId: string, branch: string, ops: unknown[], client = 'rawc') =>
  page.evaluate(
    ({ id, branch, ops, client }) =>
      new Promise<string>((resolve, reject) => {
        const token = localStorage.getItem('pano.token');
        const ws = new WebSocket(`ws://${location.host}/api/boards/${id}/ws?branch=${encodeURIComponent(branch)}`, ['pano.v1', `bearer.${token}`]);
        ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: 1, client, since: null }));
        ws.onmessage = (e) => {
          const m = JSON.parse(String(e.data));
          if (m.t === 'sync') ws.send(JSON.stringify({ t: 'txn', cs: Date.now(), ops }));
          if (m.t === 'commit' || m.t === 'ack') (ws.close(), resolve(m.t));
          if (m.t === 'reject' || m.t === 'error') (ws.close(), resolve(`${m.t}: ${m.reason}`));
        };
        ws.onerror = () => reject(new Error('ws error'));
        ws.onclose = (e) => e.code === 1006 && reject(new Error('ws closed'));
        setTimeout(() => reject(new Error('ws timeout')), 10_000);
      }),
    { id: boardId, branch, ops, client },
  );

/** Davet bağlantısı kurar; `/join/<token>` yolunu döner. */
export const invitePath = async (owner: Page, boardId: string, role = 'editor', extra: Record<string, unknown> = {}) => {
  const r = await api<{ url: string }>(owner, 'POST', `/api/p/${boardId}/invites`, { role, ...extra });
  expect(r.status).toBe(200);
  return new URL(r.body.url).pathname;
};

/** Sahibin panosuna davet bağlantısıyla giren ikinci kullanıcı (düzenleyen). */
export const joinAs = async (browser: Browser, name: string, owner: Page, boardId: string, role = 'editor') => {
  const path = await invitePath(owner, boardId, role);
  return open(browser, name, path);
};
