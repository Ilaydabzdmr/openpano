import { expect } from '@playwright/test';
import { test } from './test';

import { homeId, open, rawSendTo, stamp } from './login';

test('kenar noktasindan bosluga cekilen cizgi yeni not acar ve ona baglanir', async ({ browser }) => {
  const page = await open(browser, `Baglayan${Math.random().toString(36).slice(2, 7)}`);
  const id = await homeId(page);
  const cid = `src${Math.random().toString(36).slice(2, 7)}`;
  expect(await rawSendTo(page, id, 'main', [{ type: 'card.create', id: cid, kind: 'note', fields: { pos: { x: 100, y: 100 }, size: { w: 200 }, 'd.text': 'kaynak' }, stamp: stamp(0) }])).toBe('commit');

  const node = page.locator(`.react-flow__node[data-id="${cid}"]`);
  await expect(node).toBeVisible();
  const before = await page.locator('.react-flow__node').count();
  await node.hover();
  const handle = node.locator('.react-flow__handle-right');
  const box = (await handle.boundingBox())!;
  // Noktanın tam ortası değil, 7px yanı: geniş tutma alanı işe yarıyor mu.
  await page.mouse.move(box.x + box.width / 2 + 7, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 60, { steps: 12 });
  await page.mouse.move(box.x + 320, box.y + 80, { steps: 12 });
  await page.mouse.up();

  await expect(page.locator('.react-flow__node')).toHaveCount(before + 1);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  // Yeni not hemen yazmaya açık (düzenleyici odağı alınca yazılır).
  await expect(page.locator('[contenteditable="true"]').last()).toBeFocused();
  await page.keyboard.type('yeni fikir');
  await expect(page.locator('.react-flow__node').last()).toContainText('yeni fikir');
});
