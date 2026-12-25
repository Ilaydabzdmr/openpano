import { expect, type Page } from '@playwright/test';
import { test } from './test';

import { api, homeId, joinAs, open, rawSendTo, stamp } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);

/** Bir kartın kenar noktasından başka bir kartın üstüne gerçek fare ile çizgi çeker. */
const drag = async (page: Page, from: string, side: string, to: string) => {
  const src = page.locator(`.react-flow__node[data-id="${from}"]`);
  await src.hover();
  const box = (await src.locator(`.react-flow__handle-${side}`).first().boundingBox())!;
  const dst = (await page.locator(`.react-flow__node[data-id="${to}"]`).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(dst.x + dst.width / 2, dst.y + dst.height / 2, { steps: 15 });
  await page.mouse.up();
};

const serverEdges = async (page: Page, id: string) => {
  const r = await api<{ state: { edges: Record<string, { from: string; to: string; deleted: string | null }> } }>(page, 'GET', `/api/boards/${id}`);
  return Object.values(r.body.state.edges).filter((e) => e.deleted === null);
};

test('uye alt-pano kartindan nota baglar: sahipte de gorunur, kopya olmaz', async ({ browser }) => {
  const a = await open(browser, `Sahip${uid()}`);
  const id = await homeId(a);
  const b = await joinAs(browser, `Uye${uid()}`, a, id);
  const ops = [
    { type: 'card.create', id: 'nt1', kind: 'note', fields: { pos: { x: 700, y: 100 }, size: { w: 240 }, 'd.text': 'gorev' }, stamp: stamp(0) },
    { type: 'card.create', id: 'bd1', kind: 'board', fields: { pos: { x: 100, y: 100 }, size: { w: 240 }, 'd.title': 'New board', 'd.boardId': 'child1', 'd.color': '' }, stamp: stamp(1) },
  ];
  expect(await rawSendTo(b, id, 'main', ops)).toBe('commit');
  await expect(a.locator('.react-flow__node')).toHaveCount(2, { timeout: 10_000 });
  await expect(b.locator('.react-flow__node')).toHaveCount(2);

  await drag(b, 'bd1', 'right', 'nt1');
  await expect(b.locator('.react-flow__edge')).toHaveCount(1);
  await expect(a.locator('.react-flow__edge')).toHaveCount(1, { timeout: 10_000 });
  expect(await serverEdges(a, id)).toHaveLength(1);

  // Aynı çifti tekrar bağlamak kopya üretmez.
  await drag(b, 'bd1', 'right', 'nt1');
  await b.waitForTimeout(1000);
  await expect(b.locator('.react-flow__edge')).toHaveCount(1);
  expect(await serverEdges(a, id)).toHaveLength(1);
});

/** Kaba (touchpad benzeri: az ara adım, noktanın dışından tutma) sürüklemeler her kenardan ve her yöne bağlanmalı. */
test('kaba surukleme: her kenar noktasindan, nottan alt-pana ve tersine baglanir', async ({ browser }) => {
  const a = await open(browser, `Baglan${uid()}`);
  const id = await homeId(a);
  const ops = [
    { type: 'card.create', id: 'n1', kind: 'note', fields: { pos: { x: 100, y: 200 }, size: { w: 240 }, 'd.text': 'bir' }, stamp: stamp(0) },
    { type: 'card.create', id: 'b1', kind: 'board', fields: { pos: { x: 700, y: 200 }, size: { w: 240 }, 'd.title': 'Alt', 'd.boardId': 'child2', 'd.color': '' }, stamp: stamp(1) },
  ];
  expect(await rawSendTo(a, id, 'main', ops)).toBe('commit');
  await expect(a.locator('.react-flow__node')).toHaveCount(2);
  const coarse = async (from: string, side: string, to: string, off: number) => {
    const src = a.locator(`.react-flow__node[data-id="${from}"]`);
    await src.hover();
    const h = (await src.locator(`.react-flow__handle-${side}`).first().boundingBox())!;
    const d = (await a.locator(`.react-flow__node[data-id="${to}"]`).boundingBox())!;
    const dx = side === 'right' ? off : side === 'left' ? -off : 0;
    const dy = side === 'bottom' ? off : side === 'top' ? -off : 0;
    await a.mouse.move(h.x + h.width / 2 + dx, h.y + h.height / 2 + dy);
    await a.mouse.down();
    await a.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 3 });
    await a.mouse.up();
  };
  let n = 0;
  for (const [from, to] of [['n1', 'b1'], ['b1', 'n1']] as const) {
    for (const side of ['right', 'left', 'top', 'bottom']) {
      const before = await a.locator('.react-flow__edge').count();
      await coarse(from, side, to, 6);
      await expect(a.locator('.react-flow__edge'), `${from}->${to} ${side}`).toHaveCount(before + 1);
      n++;
    }
  }
  await a.waitForTimeout(800);
  expect((await serverEdges(a, id)).length).toBe(n);
});
