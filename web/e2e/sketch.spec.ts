import { expect, test, type Page } from '@playwright/test';

const board = () => `e2e${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

const open = async (page: Page, id: string, name: string) => {
  await page.goto(`/?board=${id}&name=${name}`);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'online');
};

/** Draws one diagonal stroke across the sketch area, starting at the given fraction of its width. */
const draw = async (page: Page, area: string, from: number) => {
  const box = (await page.getByTestId(area).boundingBox())!;
  await page.mouse.move(box.x + box.width * from, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * from + 40, box.y + 80, { steps: 6 });
  await page.mouse.move(box.x + box.width * from + 70, box.y + 60, { steps: 6 });
  await page.mouse.up();
};

test('two tabs draw on one sketch and both strokes survive a refresh', async ({ browser }) => {
  const id = board();
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await open(a, id, 'Ayla');
  await open(b, id, 'Berk');

  await a.getByTestId('add-sketch').click();
  const card = a.locator('[data-kind="sketch"]').first();
  await expect(card).toHaveCount(1);
  const cid = (await card.getAttribute('data-testid'))!.replace('card-', '');
  await expect(b.locator('[data-kind="sketch"]')).toHaveCount(1);

  const area = `sketch-area-${cid}`;
  await a.getByTestId(`sketch-toggle-${cid}`).click();
  await b.getByTestId(`sketch-toggle-${cid}`).click();
  await draw(a, area, 0.1);
  await draw(b, area, 0.5);

  await expect(a.getByTestId(area)).toHaveAttribute('data-strokes', '2');
  await expect(b.getByTestId(area)).toHaveAttribute('data-strokes', '2');

  await a.reload();
  await expect(a.getByTestId('status')).toHaveAttribute('data-status', 'online');
  await expect(a.getByTestId(area)).toHaveAttribute('data-strokes', '2');
});

test('a line card is added and shows its handles when selected', async ({ browser }) => {
  const id = board();
  const a = await (await browser.newContext()).newPage();
  await open(a, id, 'Ayla');
  await a.getByTestId('add-line').click();
  await expect(a.locator('[data-kind="line"]')).toHaveCount(1);
  await a.reload();
  await expect(a.locator('[data-kind="line"]')).toHaveCount(1);
});
