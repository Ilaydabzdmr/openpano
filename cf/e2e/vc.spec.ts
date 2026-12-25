import { expect } from '@playwright/test';
import { test } from './test';

import { api, homeId, open, rawSendTo, stamp } from './login';

const note = (id: string, text: string, off: number) => ({ type: 'card.create', id, kind: 'note', fields: { pos: { x: 10, y: 10 }, size: { w: 240 }, 'd.text': text }, stamp: stamp(off) });
const setText = (id: string, text: string, off: number) => ({ type: 'card.set', id, fields: { 'd.text': text }, stamp: stamp(off) });
const texts = async (page: any, id: string, br = 'main') => {
  const r = await api(page, 'GET', `/api/boards/${id}?branch=${br}`);
  return Object.fromEntries(Object.entries<any>(r.body.state.cards).filter(([, c]) => c.deleted === null || c.created > c.deleted).map(([k, c]) => [k, c.fields['d.text']?.v]));
};

test('commit, diff, revert (kendisi de commit), degisiklik yoksa commit olmaz', async ({ browser }) => {
  const a = await open(browser, 'Vera');
  const id = await homeId(a);
  const base = `/api/boards/${id}/vc`;
  expect(await rawSendTo(a, id, 'main', [note('k1', 'bir', 0)])).toBe('commit');
  const c1 = await api(a, 'POST', `${base}/commit`, { message: 'ilk' });
  expect(c1.body.unchanged).toBe(false);
  expect((await api(a, 'POST', `${base}/commit`, { message: 'yine' })).body.unchanged).toBe(true);

  await rawSendTo(a, id, 'main', [setText('k1', 'iki', 5), note('k2', 'yeni', 5)]);
  const diff = await api(a, 'GET', `${base}/diff?from=${c1.body.hash}&to=live:main`);
  expect(diff.body.entries.map((e: any) => [e.type, e.id])).toEqual([['changed', 'k1'], ['added', 'k2']]);
  const c2 = await api(a, 'POST', `${base}/commit`, { message: 'ikinci', expect: c1.body.hash });
  // Dal ucu başka yere gitmişse CAS reddeder.
  expect((await api(a, 'POST', `${base}/commit`, { message: 'x', expect: c1.body.hash })).status).toBe(409);

  const rv = await api(a, 'POST', `${base}/revert`, { to: c1.body.hash });
  expect(rv.status).toBe(200);
  expect(await texts(a, id)).toEqual({ k1: 'bir' });
  const log = await api(a, 'GET', `${base}/log`);
  expect(log.body.map((e: any) => e.message)).toEqual(['Restored: ilk', 'ikinci', 'ilk']);
  // revert geri alınabilir: ikinci commit'e dön.
  await api(a, 'POST', `${base}/revert`, { to: c2.body.hash });
  expect(await texts(a, id)).toEqual({ k1: 'iki', k2: 'yeni' });
  expect((await api(a, 'POST', `${base}/revert`, { to: 'a'.repeat(64) })).status).toBe(404);
});

test('dal: ayri canli pano; merge cakismasi alan alan cozulur', async ({ browser }) => {
  const a = await open(browser, 'Mert');
  const id = await homeId(a);
  const base = `/api/boards/${id}/vc`;
  await rawSendTo(a, id, 'main', [note('k1', 'taban', 0), note('k2', 'iki', 0)]);
  await api(a, 'POST', `${base}/commit`, { message: 'taban' });
  expect((await api(a, 'POST', `${base}/branch`, { name: 'ad', from: 'main' })).status).toBe(200);
  expect((await api(a, 'POST', `${base}/branch`, { name: 'ad', from: 'main' })).status).toBe(409);
  expect((await api(a, 'POST', `${base}/branch`, { name: 'kotu ad!', from: 'main' })).status).toBe(400);

  // Dalda ve main'de aynı alan farklı değişir; dalda ayrıca yeni kart.
  await rawSendTo(a, id, 'ad', [setText('k1', 'dal', 10), note('k3', 'dalda', 10)]);
  await rawSendTo(a, id, 'main', [setText('k1', 'ana', 20)]);
  expect(await texts(a, id, 'ad')).toEqual({ k1: 'dal', k2: 'iki', k3: 'dalda' });
  expect(await texts(a, id, 'main')).toEqual({ k1: 'ana', k2: 'iki' });
  await api(a, 'POST', `${base}/commit`, { branch: 'ad', message: 'dal işi' });
  await api(a, 'POST', `${base}/commit`, { message: 'ana işi' });

  const first = await api(a, 'POST', `${base}/merge`, { into: 'main', from: 'ad' });
  expect(first.body.applied).toBe(false);
  expect(first.body.conflicts).toMatchObject([{ kind: 'card', id: 'k1', field: 'd.text', ours: 'ana', theirs: 'dal' }]);
  expect(await texts(a, id, 'main')).toEqual({ k1: 'ana', k2: 'iki' }); // hiçbir şey uygulanmadı

  const second = await api(a, 'POST', `${base}/merge`, { into: 'main', from: 'ad', picks: [{ kind: 'card', id: 'k1', field: 'd.text', side: 'theirs' }] });
  expect(second.body.applied).toBe(true);
  expect(await texts(a, id, 'main')).toEqual({ k1: 'dal', k2: 'iki', k3: 'dalda' });
  const log = await api(a, 'GET', `${base}/log`);
  expect(log.body[0].parents).toHaveLength(2);
  expect((await api(a, 'POST', `${base}/merge`, { into: 'main', from: 'ad' })).body.upToDate).toBe(true);
  expect((await api(a, 'DELETE', `${base}/branch?name=ad`)).status).toBe(200);
  expect((await api(a, 'DELETE', `${base}/branch?name=main`)).status).toBe(409);
});

test('merge lww: yeni damga kazanir', async ({ browser }) => {
  const a = await open(browser, 'Lale');
  const id = await homeId(a);
  const base = `/api/boards/${id}/vc`;
  await rawSendTo(a, id, 'main', [note('k1', 'taban', 0)]);
  await api(a, 'POST', `${base}/commit`, { message: 'taban' });
  await api(a, 'POST', `${base}/branch`, { name: 'x', from: 'main' });
  await rawSendTo(a, id, 'main', [setText('k1', 'ana-eski', 10)]);
  await rawSendTo(a, id, 'x', [setText('k1', 'dal-yeni', 50)]);
  await api(a, 'POST', `${base}/commit`, { message: 'a' });
  await api(a, 'POST', `${base}/commit`, { branch: 'x', message: 'b' });
  const r = await api(a, 'POST', `${base}/merge`, { into: 'main', from: 'x', strategy: 'lww' });
  expect(r.body.applied).toBe(true);
  expect(await texts(a, id)).toEqual({ k1: 'dal-yeni' });
});

test('ayni dosya tek nesne (dedup)', async ({ browser }) => {
  const a = await open(browser, 'Dilan');
  const up = (name: string) =>
    a.evaluate(async (n) => {
      const res = await fetch(`/api/files?name=${n}`, { method: 'PUT', headers: { Authorization: `Bearer ${localStorage.getItem('pano.token')}`, 'Content-Type': 'text/plain' }, body: 'ayni icerik' });
      return ((await res.json()) as { url: string }).url;
    }, name);
  const u1 = await up('a.txt');
  expect(await up('b.txt')).toBe(u1);
  expect(u1).toMatch(/^\/api\/files\/[0-9a-f]{64}$/);
});
