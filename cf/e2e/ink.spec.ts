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

test('silgi yalniz gectigi yeri siler, Blend renkleri karistirir', async ({ browser }, info) => {
  const a = await open(browser, 'Deniz');
  const id = await homeId(a);
  const b = await joinAs(browser, 'Efe', a, id);
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();
  await a.getByRole('button', { name: 'Draw', exact: true }).first().click();
  const drag = async (pts: number[][], steps = 8) => {
    await a.mouse.move(pts[0][0], pts[0][1]);
    await a.mouse.down();
    for (const [x, y] of pts.slice(1)) await a.mouse.move(x, y, { steps });
    await a.mouse.up();
  };
  const zigzag = (x0: number, x1: number) => Array.from({ length: 16 }, (_, i) => [i % 2 ? x1 : x0, 350 + i * 8]);
  const local = a.locator('[class*="drawLayer"] path');

  // İki renkli alan yan yana, sınırı Blend ile karıştırılır.
  await a.getByRole('button', { name: 'Size 12' }).click();
  await a.getByRole('button', { name: 'Kalem rengi #F0504F' }).click();
  await drag(zigzag(500, 600));
  await a.getByRole('button', { name: 'Kalem rengi #4C7CF5' }).click();
  await drag(zigzag(606, 706));
  await a.screenshot({ path: info.outputPath('1-once.png') });
  await a.getByRole('button', { name: 'Blend colors' }).click();
  // Seçili boy Blend'de de geçerli: araç değişmez, büyük boy daha geniş alanı karıştırır.
  const tones = async (size: number) => {
    await a.getByRole('button', { name: `Size ${size}`, exact: true }).click();
    await drag([[603, 345], [603, 475]], 20);
    await expect(a.locator('[class*="drawLayer"] > svg > g > g')).toHaveCount(2);
    const n = await local.count();
    await a.keyboard.press('Control+z');
    await expect(local).toHaveCount(2);
    return n;
  };
  const small = await tones(2);
  expect(await tones(12)).toBeGreaterThan(small * 1.5);
  await a.getByRole('button', { name: 'Size 3', exact: true }).click();
  for (let i = 0; i < 4; i += 1) await drag([[603, 345], [603, 475]], 20);
  const colors = await local.evaluateAll((els) => new Set(els.map((e) => e.getAttribute('stroke'))).size);
  expect(colors).toBeGreaterThan(10);
  await a.screenshot({ path: info.outputPath('2-karisik.png') });
  // Bir hareket = bir geri alma adımı.
  for (let i = 0; i < 4; i += 1) await a.keyboard.press('Control+z');
  await expect(local).toHaveCount(2);
  for (let i = 0; i < 4; i += 1) await a.keyboard.press('Control+Shift+z');

  // Silgi ortadan geçer: iki alan da durur, izi boşalır, karşı taraf canlı görür.
  await a.getByRole('button', { name: 'Eraser' }).click();
  await drag([[480, 410], [730, 410]], 20);
  await a.screenshot({ path: info.outputPath('3-silgi.png') });
  await expect(b.locator('svg[class*="remoteInk"] path').first()).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => b.locator('svg[class*="remoteInk"] path').count(), { timeout: 10_000 }).toBe(await local.count());

  await a.getByRole('button', { name: 'Done' }).click();
  await expect
    .poll(async () => ((await serverCards(a, id)).find((c) => c.kind === 'drawing')?.fields.strokes as { colors?: string[] }[] | undefined)?.some((s) => s.colors), { timeout: 10_000 })
    .toBe(true);
  await expect(b.locator('[class*="drawing"] path').first()).toBeVisible({ timeout: 10_000 });
  await b.screenshot({ path: info.outputPath('4-karsi-taraf.png') });
});

test('eskiz kartinda kismi silgi ve tek adimda geri alma', async ({ browser }) => {
  const a = await open(browser, 'Gizem');
  const id = await homeId(a);
  await a.getByRole('button', { name: 'More cards' }).click();
  await a.getByRole('button', { name: 'Sketch' }).click();
  await a.locator('[class*="sketch"]').first().click();
  await a.getByRole('button', { name: 'Draw', exact: true }).first().click();
  const box = (await a.locator('[class*="sketchEditing"]').boundingBox())!;
  const y = box.y + 50;
  await a.mouse.move(box.x + 20, y);
  await a.mouse.down();
  await a.mouse.move(box.x + 140, y, { steps: 5 });
  await a.mouse.up();
  await a.getByRole('button', { name: 'Eraser' }).click();
  await a.mouse.move(box.x + 80, y - 30);
  await a.mouse.down();
  await a.mouse.move(box.x + 80, y + 30, { steps: 6 });
  await a.mouse.up();
  const count = async () => ((await serverCards(a, id)).find((c) => c.kind === 'sketch')?.fields.strokes as unknown[])?.length;
  await expect.poll(count, { timeout: 10_000 }).toBe(2);
  // Seçili boy silgide de geçerli: araç değişmez, büyük boy daha geniş siler.
  const gap = async () => {
    const strokes = (await serverCards(a, id)).find((c) => c.kind === 'sketch')?.fields.strokes as { points: number[] }[];
    const xs = strokes.map((s) => s.points.filter((_, i) => i % 2 === 0)).sort((p, q) => p[0] - q[0]);
    return Math.min(...xs[1]) - Math.max(...xs[0]);
  };
  const normal = await gap();
  await a.keyboard.press('Control+z');
  await expect.poll(count, { timeout: 10_000 }).toBe(1);
  await a.getByRole('button', { name: 'Size 12', exact: true }).click();
  await a.mouse.move(box.x + 80, y - 30);
  await a.mouse.down();
  await a.mouse.move(box.x + 80, y + 30, { steps: 6 });
  await a.mouse.up();
  await expect.poll(count, { timeout: 10_000 }).toBe(2);
  expect(await gap()).toBeGreaterThan(normal * 2);
  await a.keyboard.press('Control+z');
  await expect.poll(count, { timeout: 10_000 }).toBe(1);
});

test('Fill kapali sekli doldurur, silgi dolguyu keser, acik alanda uyarir', async ({ browser }, info) => {
  const a = await open(browser, 'Hale');
  const id = await homeId(a);
  const b = await joinAs(browser, 'Irmak', a, id);
  await expect(b.getByText('Saved', { exact: true })).toBeVisible();
  await a.getByRole('button', { name: 'Draw', exact: true }).first().click();
  const circle = async (cx: number, cy: number, r: number, end = 2 * Math.PI) => {
    for (let i = 0; i <= 40; i += 1) {
      const t = (end * i) / 40;
      await a.mouse.move(cx + r * Math.cos(t), cy + r * Math.sin(t));
      if (!i) await a.mouse.down();
    }
    await a.mouse.up();
  };
  const fills = a.locator('[class*="drawLayer"] path[fill-rule="evenodd"]');
  await circle(520, 430, 80);
  // Ucu tam kapanmamış daire de dolar.
  await circle(720, 430, 80, 2 * Math.PI - 0.12);
  await a.getByRole('button', { name: 'Fill shape' }).click();
  await a.getByRole('button', { name: 'Kalem rengi #FFC93C' }).click();
  await a.mouse.click(520, 430);
  await expect(fills).toHaveCount(1);
  await a.getByRole('button', { name: 'Kalem rengi #F25CB8' }).click();
  await a.mouse.click(720, 430);
  await expect(fills).toHaveCount(2);
  await a.keyboard.press('Control+z');
  await expect(fills).toHaveCount(1);
  await a.keyboard.press('Control+Shift+z');
  await expect(fills).toHaveCount(2);
  // Aynı yeri yeniden boyamak dolguyu biriktirmez.
  await a.mouse.click(520, 430);
  await expect(fills).toHaveCount(2);
  await a.mouse.click(620, 300);
  await expect(a.getByText(/No closed shape here/)).toBeVisible();
  await expect(fills).toHaveCount(2);
  await a.screenshot({ path: info.outputPath('1-dolu.png') });
  await a.getByRole('button', { name: 'Eraser' }).click();
  await a.mouse.move(420, 430);
  await a.mouse.down();
  await a.mouse.move(820, 430, { steps: 20 });
  await a.mouse.up();
  await expect(fills).toHaveCount(4);
  await a.screenshot({ path: info.outputPath('2-silgi.png') });
  await a.getByRole('button', { name: 'Done' }).click();
  await expect(b.locator('[class*="drawing"] path[fill-rule="evenodd"]')).toHaveCount(4, { timeout: 10_000 });
  await b.screenshot({ path: info.outputPath('3-karsi-taraf.png') });
});
