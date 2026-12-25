import { expect } from '@playwright/test';
import { test } from './test';

import { homeId, joinAs, open, serverCards } from './login';

test('cizim: canli gorunur, Ctrl+Z / Ctrl+Shift+Z, tam renk secici', async ({ browser }) => {
  const a = await open(browser, 'Ayse');
  const id = await homeId(a);
  const b = await joinAs(browser, 'Burak', a, id);
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();

  await a.getByRole('button', { name: 'Draw', exact: true }).first().click();
  await expect(a.getByText(/Drawing mode/)).toBeVisible();

  // Tam renk: hex kutusuna yazılan renk kaleme geçer.
  await a.getByRole('button', { name: 'Any color' }).click();
  const hex = a.getByLabel('Hex color');
  await hex.fill('#12AB34');
  await a.keyboard.press('Escape');
  await expect(a.getByRole('dialog', { name: 'Pick any color' })).toHaveCount(0);

  // Fare basılıyken Burak çizgiyi canlı görür.
  await a.mouse.move(600, 400);
  await a.mouse.down();
  await a.mouse.move(700, 450, { steps: 10 });
  const remote = b.locator('svg[class*="remoteInk"] path');
  await expect(remote).toHaveCount(1, { timeout: 10_000 });
  await expect(remote.first()).toHaveAttribute('stroke', '#12AB34');
  await a.mouse.up();

  // İkinci çizgi, sonra geri al / yinele.
  await a.mouse.move(600, 500);
  await a.mouse.down();
  await a.mouse.move(700, 550, { steps: 6 });
  await a.mouse.up();
  const local = a.locator('[class*="drawLayer"] path');
  await expect(local).toHaveCount(2);
  await expect(remote).toHaveCount(2, { timeout: 10_000 });
  await a.keyboard.press('Control+z');
  await expect(local).toHaveCount(1);
  await expect(remote).toHaveCount(1, { timeout: 10_000 });
  await a.keyboard.press('Control+Shift+z');
  await expect(local).toHaveCount(2);
  await a.keyboard.press('Control+z');

  // Bitti: canlı iz kalkar, tek çizgili çizim kartı oluşur.
  await a.getByRole('button', { name: 'Done' }).click();
  await expect(remote).toHaveCount(0, { timeout: 10_000 });
  await expect
    .poll(async () => (await serverCards(a, id)).filter((c) => c.kind === 'drawing').map((c) => (c.fields.strokes as unknown[]).length), { timeout: 10_000 })
    .toEqual([1]);
});

test('eskiz karti: canli cizgi ve kendi cizgisini geri alma', async ({ browser }) => {
  const a = await open(browser, 'Ece');
  const id = await homeId(a);
  const b = await joinAs(browser, 'Fatih', a, id);
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();

  await a.getByRole('button', { name: 'More cards' }).click();
  await a.getByRole('button', { name: 'Sketch' }).click();
  const cardA = a.locator('[class*="sketch"]').first();
  await expect(cardA).toBeVisible();
  await cardA.click();
  await a.getByRole('button', { name: 'Draw', exact: true }).first().click();
  await expect(a.locator('[class*="sketchEditing"]')).toBeVisible();

  const box = (await a.locator('[class*="sketchEditing"]').boundingBox())!;
  const cardB = b.locator('[class*="sketch"]').first();
  await a.mouse.move(box.x + 20, box.y + 20);
  await a.mouse.down();
  await a.mouse.move(box.x + 80, box.y + 60, { steps: 8 });
  await expect(cardB.locator('path')).toHaveCount(1, { timeout: 10_000 });
  await a.mouse.up();

  await a.mouse.move(box.x + 30, box.y + 70);
  await a.mouse.down();
  await a.mouse.move(box.x + 90, box.y + 90, { steps: 5 });
  await a.mouse.up();
  await expect.poll(async () => ((await serverCards(a, id)).find((c) => c.kind === 'sketch')?.fields.strokes as unknown[])?.length, { timeout: 10_000 }).toBe(2);

  await a.keyboard.press('Control+z');
  await expect(cardA.locator('path')).toHaveCount(1);
  await expect.poll(async () => ((await serverCards(a, id)).find((c) => c.kind === 'sketch')?.fields.strokes as unknown[])?.length, { timeout: 10_000 }).toBe(1);
  await expect(cardB.locator('path')).toHaveCount(1, { timeout: 10_000 });
  await a.getByRole('button', { name: 'Redo (Ctrl+Shift+Z)' }).click();
  await expect(cardA.locator('path')).toHaveCount(2);
});
