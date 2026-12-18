import { expect, test, type Page } from '@playwright/test';

const board = () => `s${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

const open = async (page: Page, id: string, name: string) => {
  await page.goto(`/?board=${id}&name=${name}`);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'online');
};

test('dragging a note onto a column puts it inside; moving it out brings it back', async ({ page }) => {
  await open(page, board(), 'Ayla');
  await page.getByTestId('add-column').click();
  await page.getByTestId('add-note').click();
  await expect(page.locator('.card.column')).toHaveCount(1);
  await expect(page.locator('.react-flow__node [data-kind="note"]')).toHaveCount(1);

  const note = page.locator('.react-flow__node').filter({ has: page.locator('[data-kind="note"]') });
  const items = page.locator('[data-testid^="column-items-"]');
  const nb = (await note.boundingBox())!;
  const ib = (await items.boundingBox())!;
  await page.mouse.move(nb.x + 8, nb.y + 6);
  await page.mouse.down();
  await page.mouse.move(ib.x + ib.width / 2, ib.y + ib.height / 2, { steps: 12 });
  await page.mouse.up();

  await expect(page.getByTestId('column-count')).toHaveText('1');
  await expect(page.locator('[data-testid^="child-"]')).toHaveCount(1);

  await page.locator('[data-testid^="child-"]').hover();
  await page.getByRole('button', { name: /Move out/ }).click();
  await expect(page.locator('[data-testid^="child-"]')).toHaveCount(0);
  await expect(page.locator('.react-flow__node [data-kind="note"]')).toHaveCount(1);
});

test('two tabs edit different table cells and both edits survive', async ({ browser }) => {
  const id = board();
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await open(a, id, 'Ayla');
  await a.getByTestId('add-table').click();
  await expect(a.getByTestId('cell-0-0')).toBeVisible();
  await open(b, id, 'Bora');
  await expect(b.getByTestId('cell-0-0')).toBeVisible();

  await a.getByTestId('cell-0-0').click();
  await a.getByLabel('Cell A1').fill('from-a');
  await b.getByTestId('cell-1-1').click();
  await b.getByLabel('Cell B2').fill('from-b');
  await a.getByLabel('Cell A1').press('Enter');
  await b.getByLabel('Cell B2').press('Enter');

  for (const p of [a, b]) {
    await expect(p.getByTestId('cell-0-0')).toContainText('from-a');
    await expect(p.getByTestId('cell-1-1')).toContainText('from-b');
  }
});

test('document and map cards are created and keep their fields', async ({ page }) => {
  await open(page, board(), 'Ayla');
  await page.getByTestId('add-document').click();
  await page.getByTestId('document-card').dblclick();
  await page.getByLabel('Document title').fill('Plan');
  await page.getByLabel('Document title').blur();
  await page.getByRole('button', { name: /close/i }).click();
  await expect(page.getByTestId('document-card')).toContainText('Plan');

  await page.getByTestId('add-map').click();
  await page.getByLabel('Latitude').fill('41.01');
  await page.getByLabel('Longitude').fill('28.97');
  await page.getByRole('button', { name: 'Show on map' }).click();
  await expect(page.getByTestId('map-card')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('map-card')).toContainText('41.0100, 28.9700');
});
