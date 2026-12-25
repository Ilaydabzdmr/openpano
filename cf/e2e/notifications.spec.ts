import { expect } from '@playwright/test';
import { test } from './test';

import { api, homeId, joinAs, open, rawSendTo, stamp } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);

test('uye sahibin panosunu duzenler, cikar; sahip tek ozet bildirim gorur', async ({ browser }) => {
  const tag = uid();
  const owner = await open(browser, `Sahip${tag}`);
  const id = await homeId(owner);
  const member = await joinAs(browser, `Uye${tag}`, owner, id);
  const n = (k: string) => `${k}${tag}`;

  // Sahibin kendi degisikligi bildirim uretmez.
  expect(await rawSendTo(owner, id, 'main', [{ type: 'card.create', id: n('own'), kind: 'note', fields: { pos: { x: 10, y: 10 } }, stamp: stamp(0) }])).toBe('commit');

  // Uye: 2 not, cok sayida kalem cizgisi, 1 dosya karti; ayri ayri commit'ler.
  const mk = (ops: unknown[], i: number) => rawSendTo(member, id, 'main', ops, `rawm${i}`);
  expect(await mk([{ type: 'card.create', id: n('a'), kind: 'note', fields: { pos: { x: 100, y: 100 }, 'd.text': 'x' }, stamp: stamp(1, 'rawm0') }], 0)).toBe('commit');
  expect(await mk([{ type: 'card.create', id: n('b'), kind: 'note', fields: { pos: { x: 300, y: 100 } }, stamp: stamp(2, 'rawm1') }], 1)).toBe('commit');
  expect(await mk([{ type: 'card.create', id: n('d'), kind: 'drawing', fields: { pos: { x: 100, y: 300 }, 'd.strokes': [] }, stamp: stamp(3, 'rawm2') }], 2)).toBe('commit');
  for (let i = 0; i < 4; i++) expect(await mk([{ type: 'card.set', id: n('d'), fields: { 'd.strokes': Array.from({ length: i + 1 }, (_, k) => ({ color: '#ffffff', size: 3, points: [k, k, k + 5, k + 5] })) }, stamp: stamp(10 + i, `rawm${3 + i}`) }], 3 + i)).toBe('commit');
  expect(await mk([{ type: 'card.create', id: n('f'), kind: 'file', fields: { pos: { x: 500, y: 100 }, 'd.name': 'a.pdf' }, stamp: stamp(20, 'rawm7') }], 7)).toBe('commit');
  expect(await mk([{ type: 'card.set', id: n('own'), fields: { 'd.text': 'uye duzeltti' }, stamp: stamp(30, 'rawm8') }], 8)).toBe('commit');

  // Yenileme/kisa kopma: 2 dakika dolmadan ozet yok.
  expect((await api(owner, 'GET', '/api/notifications')).body.unread).toBe(0);
  expect((await api(owner, 'POST', `/api/dev/boards/${id}/sweep`, { advanceMs: 60_000 })).body.closed).toBe(0);
  expect((await api(owner, 'GET', '/api/notifications')).body.unread).toBe(0);

  // Uyenin kendi kutusu bos (alici yalniz pano sahibi).
  expect((await api(member, 'GET', '/api/notifications')).body.items).toHaveLength(0);
  // Uye hala panoda (sekmesi acik): 3 dakika gecse de ziyaret surer.
  expect((await api(owner, 'POST', `/api/dev/boards/${id}/sweep`, { advanceMs: 3 * 60_000 })).body.closed).toBe(0);
  // Uye sekmeyi kapatir; 2 dakika dolunca tek ozet.
  await member.context().close();
  // Son baglantinin kapanma olayi gecikebilir: kapanana kadar yokla (sweep tekrar cagrilabilir).
  await expect.poll(async () => (await api(owner, 'POST', `/api/dev/boards/${id}/sweep`, { advanceMs: 3 * 60_000 })).body.closed).toBe(1);
  const feed = (await api(owner, 'GET', '/api/notifications')).body;
  expect(feed.unread).toBe(1);
  expect(feed.items).toHaveLength(1);
  expect(feed.items[0].text).toBe(`Uye${tag} added 2 notes, drew 1 drawing, uploaded 1 file, edited 1 card on 'My board'`);

  // Arayuz: zil sayaci, acilinca okundu.
  await owner.reload();
  await expect(owner.getByLabel('Add card')).toBeVisible();
  const bell = owner.getByRole('button', { name: 'Notifications, 1 unread' });
  await expect(bell).toBeVisible();
  await expect(owner.getByTestId('bell-count')).toHaveText('1');
  await bell.click();
  const pop = owner.getByRole('dialog', { name: 'Notifications' });
  await expect(pop).toContainText(`Uye${tag} added 2 notes, drew 1 drawing, uploaded 1 file, edited 1 card`);
  await expect(pop.getByRole('link', { name: 'Open board' })).toBeVisible();
  await expect(owner.getByTestId('bell-count')).toHaveCount(0);
  await owner.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await expect(owner.getByRole('button', { name: 'Notifications' })).toBeFocused();
  expect((await api(owner, 'GET', '/api/notifications')).body.unread).toBe(0);
});

const nt = (id: string, text: string) => ({ type: 'card.create', id, kind: 'note', fields: { pos: { x: 10, y: 10 }, size: { w: 240 }, 'd.text': text }, stamp: stamp(0) });

test('zil: tek bildirim silinir, Clear all hepsini siler (sunucuda gercekten)', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const owner = await open(browser, `SahipZ${tag}`);
  const made = await api<{ id: string }>(owner, 'POST', '/api/projects', { name: `AcikZ${tag}`, description: 'x', visibility: 'public' });
  const pid = made.body.id;
  await rawSendTo(owner, pid, 'main', [nt('k1', 'taban')]);
  await api(owner, 'POST', `/api/boards/${pid}/vc/commit`, { message: 'taban' });
  // Iki ayri oneri bildirimi uret: iki misafir birer oneri acar.
  for (const who of ['A', 'B']) {
    const g = await open(browser, `Misafir${who}${tag}`);
    const br = (await api<{ branch: string }>(g, 'POST', `/api/boards/${pid}/suggest`)).body.branch;
    await rawSendTo(g, pid, br, [nt(`g${who}`, `o${who}`)]);
    expect((await api(g, 'POST', `/api/p/${pid}/suggestions`, { title: `Oneri ${who}` })).status).toBe(201);
  }
  const feed = async () => (await api<{ items: { id: number; text: string }[] }>(owner, 'GET', '/api/notifications')).body.items;
  expect((await feed()).length).toBeGreaterThanOrEqual(2);

  await owner.goto(`/pano/${pid}`);
  await owner.getByRole('button', { name: /^Notifications/ }).click();
  const before = (await feed()).length;
  await owner.getByTestId('bell-delete').first().click();
  await expect(owner.getByTestId('bell-delete')).toHaveCount(before - 1);
  expect(await feed()).toHaveLength(before - 1); // sunucuda da gitti
  await owner.screenshot({ path: '/tmp/claude-1000/s/275160609562/scratchpad/zil-silme.png' });

  await owner.getByTestId('bell-clear-all').click();
  await expect(owner.getByTestId('bell-delete')).toHaveCount(0);
  expect(await feed()).toHaveLength(0);
  // Olmayan id sessizce gecer.
  expect((await api(owner, 'DELETE', '/api/notifications/999999')).status).toBe(200);
});
