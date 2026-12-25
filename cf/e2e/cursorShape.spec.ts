import { expect } from '@playwright/test';
import { test } from './test';

import { joinAs, homeId, open } from './login';

test('uzak imlec sekli: kartin ustunde el, bosta ok; yerel imlec ok', async ({ browser }) => {
  const a = await open(browser, 'Ela');
  const id = await homeId(a);
  const b = await joinAs(browser, 'Can', a, id);
  await a.getByRole('button', { name: 'Note' }).click();
  await expect(a.locator('.react-flow__node').first()).toBeVisible();

  // Boşlukta yerel imleç renkli ok (PNG data URL).
  const paneCursor = await a.evaluate(() => getComputedStyle(document.querySelector('.react-flow__pane')!, '::before').cursor);
  expect(paneCursor).toContain('data:image/png');

  const box = (await a.locator('.react-flow__node').first().boundingBox())!;
  const shape = () => b.locator('svg[data-kind]').first().getAttribute('data-kind');

  // Kartın gövdesine gel: B'de el.
  await a.mouse.move(box.x - 60, box.y - 40);
  await a.mouse.move(box.x + box.width - 6, box.y + 6, { steps: 4 });
  await expect.poll(shape, { timeout: 10_000 }).toBe('hand');

  // Boşluğa dön: ok.
  await a.mouse.move(box.x + box.width + 120, box.y + box.height + 120, { steps: 4 });
  await expect.poll(shape, { timeout: 10_000 }).toBe('arrow');
});
