import type { Browser, Page } from '@playwright/test';

import { api, homeId, joinAs, open, rawSendTo, stamp } from './login';

export const note = (id: string, text: string, off: number) => ({ type: 'card.create', id, kind: 'note', fields: { pos: { x: 10, y: 10 }, size: { w: 240 }, 'd.text': text }, stamp: stamp(off) });
export const setText = (id: string, text: string, off: number) => ({ type: 'card.set', id, fields: { 'd.text': text }, stamp: stamp(off) });

export const putFile = (page: Page, pid: string, br: string, path: string, text: string) =>
  page.evaluate(
    async ({ pid, br, path, text }) => {
      const res = await fetch(`/api/p/${pid}/files?path=${encodeURIComponent(path)}&branch=${br}`, { method: 'PUT', headers: { Authorization: `Bearer ${localStorage.getItem('pano.token')}` }, body: text });
      return res.status;
    },
    { pid, br, path, text },
  );

/** Sahip + editor + ikinci editor + yorumcu + izleyici içeren proje; main ve "ad" dalı hazır (k1 ortak; dalda yeni k2 ve a.txt). */
export const setup = async (browser: Browser, name: string) => {
  // Dev girişinde aynı ad aynı hesap ve aynı pano demek: ad benzersiz olmazsa tekrar/retry önceki denemenin birleşmiş panosunda başlar.
  const ownerName = `${name}-${Date.now().toString(36)}`;
  const owner = await open(browser, ownerName);
  const pid = await homeId(owner);
  const vc = `/api/boards/${pid}/vc`;
  await rawSendTo(owner, pid, 'main', [note('k1', 'taban', 0)]);
  await putFile(owner, pid, 'main', 'a.txt', 'bir\niki\nüç\n');
  await api(owner, 'POST', `${vc}/commit`, { message: 'taban' });
  await api(owner, 'POST', `${vc}/branch`, { name: 'ad', from: 'main' });
  await rawSendTo(owner, pid, 'ad', [note('k2', 'yeni', 10)]);
  await putFile(owner, pid, 'ad', 'a.txt', 'bir\nİKİ\nüç\ndört\n');
  await api(owner, 'POST', `${vc}/commit`, { branch: 'ad', message: 'dal işi' });
  const editor = await joinAs(browser, `${ownerName}-Ece`, owner, pid, 'editor');
  const other = await joinAs(browser, `${ownerName}-Okan`, owner, pid, 'editor');
  const commenter = await joinAs(browser, `${ownerName}-Cem`, owner, pid, 'commenter');
  const viewer = await joinAs(browser, `${ownerName}-Veli`, owner, pid, 'viewer');
  const settings = (patch: object) => api(owner, 'PATCH', `/api/p/${pid}`, patch);
  const head = async (p: Page, n: number) => (await api(p, 'GET', `/api/p/${pid}/proposals/${n}`)).body.head as string;
  return { owner, editor, other, commenter, viewer, pid, vc, settings, head, base: `/api/p/${pid}/proposals` };
};

