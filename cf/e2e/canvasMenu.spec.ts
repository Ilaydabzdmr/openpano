import { expect } from '@playwright/test';
import { test } from './test';

import { homeId, open, rawSendTo, stamp } from './login';

test('sag tik: baglantida kendi menu (remove), bosluktaki menu not ekler, tarayici menusu cikmaz', async ({ browser }) => {
  const tag = Math.random().toString(36).slice(2, 7);
  const page = await open(browser, `Menu${tag}`);
  const id = await homeId(page);
  const [a, b] = [`a${tag}`, `b${tag}`];
  const mk = (cid: string, x: number, off: number) => ({ type: 'card.create', id: cid, kind: 'note', fields: { pos: { x, y: 200 }, size: { w: 200 }, 'd.text': cid }, stamp: stamp(off) });
  expect(await rawSendTo(page, id, 'main', [mk(a, 100, 0), mk(b, 600, 1)])).toBe('commit');
  expect(await rawSendTo(page, id, 'main', [{ type: 'edge.create', id: `e${tag}`, from: a, to: b, fields: {}, stamp: stamp(2) }])).toBe('commit');

  const path = page.locator('.react-flow__edge-interaction').first();
  await expect(path).toHaveCount(1);
  const mid = async () => {
    const r = (await path.boundingBox())!;
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const prevented = page.evaluate(() => new Promise<boolean>((res) => document.addEventListener('contextmenu', (e) => setTimeout(() => res(e.defaultPrevented)), { once: true })));
  let m = await mid();
  await page.mouse.click(m.x, m.y, { button: 'right' });
  expect(await prevented).toBe(true);
  const menu = page.getByRole('menu', { name: 'Connection menu' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  m = await mid();
  await page.mouse.click(m.x, m.y, { button: 'right' });
  await menu.getByRole('menuitem', { name: 'Remove connection' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);

  const before = await page.locator('.react-flow__node').count();
  await page.mouse.click(700, 600, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Add note here' }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(before + 1);
});
