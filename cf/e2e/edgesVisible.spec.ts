import { expect } from '@playwright/test';
import { test } from './test';

import { homeId, joinAs, open, rawSendTo, stamp } from './login';

const uid = () => Math.random().toString(36).slice(2, 7);

/** Ok DOM'da olsa da katman 0 genişlikteyse (svg { max-width: 100% } kazası) hiçbir şey çizilmez: gerçek boyuta bak. */
const painted = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const svgs = [...document.querySelectorAll('.react-flow__edges svg')];
    return svgs.length > 0 && svgs.every((s) => s.getBoundingClientRect().width > 0);
  });

const link = async (page: import('@playwright/test').Page, from: string, to: string) => {
  const src = page.locator(`.react-flow__node[data-id="${from}"]`);
  await src.hover();
  const h = (await src.locator('.react-flow__handle-right').first().boundingBox())!;
  const d = (await page.locator(`.react-flow__node[data-id="${to}"]`).boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 15 });
  await page.mouse.up();
};

/** Ok kim çizerse çizsin sahip, editör ve izleyici görür; sayfa yenilenince de kalır. */
test('oklar herkeste gorunur: sahip ve editor cizer, editor ve izleyici gorur, yenilemeden sonra da', async ({ browser }) => {
  const owner = await open(browser, `Sahip${uid()}`);
  const id = await homeId(owner);
  const editor = await joinAs(browser, `Edit${uid()}`, owner, id);
  const viewer = await joinAs(browser, `Izle${uid()}`, owner, id, 'viewer');
  const mk = (cid: string, x: number, y: number) => ({ type: 'card.create', id: cid, kind: 'note', fields: { pos: { x, y }, size: { w: 240 }, 'd.text': cid }, stamp: stamp(x + y) });
  expect(await rawSendTo(owner, id, 'main', [mk('a', 100, 100), mk('b', 700, 100), mk('c', 100, 500), mk('d', 700, 500)])).toBe('commit');
  for (const p of [owner, editor, viewer]) await expect(p.locator('.react-flow__node')).toHaveCount(4, { timeout: 10_000 });

  await link(owner, 'a', 'b'); // sahip çizer
  await link(editor, 'c', 'd'); // editör çizer
  for (const [n, p] of [['sahip', owner], ['editor', editor], ['izleyici', viewer]] as const) {
    await expect(p.locator('.react-flow__edge'), `${n} (canli)`).toHaveCount(2, { timeout: 10_000 });
  }
  await owner.waitForTimeout(800);
  for (const [n, p] of [['sahip', owner], ['editor', editor], ['izleyici', viewer]] as const) expect(await painted(p), `${n}: ok katmani`).toBe(true);
  for (const [n, p] of [['sahip', owner], ['editor', editor], ['izleyici', viewer]] as const) {
    await p.reload();
    await expect(p.locator('.react-flow__node'), `${n} dugum`).toHaveCount(4, { timeout: 10_000 });
    await expect(p.locator('.react-flow__edge'), `${n} (yenileme)`).toHaveCount(2, { timeout: 10_000 });
    await p.waitForTimeout(300);
    expect(await painted(p), `${n} (yenileme): ok katmani`).toBe(true);
  }
});
