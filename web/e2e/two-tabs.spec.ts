import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __pano: { client: unknown; offline(): void; online(): void };
  }
}

const board = () => `e2e${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

const open = async (page: Page, id: string, name: string) => {
  await page.goto(`/?board=${id}&name=${name}`);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'online');
};

const cards = (page: Page, kind = 'note') => page.locator(`.react-flow__node [data-kind="${kind}"]`);

/** Top-left of a card in board coordinates, read from the node's transform. */
const position = async (page: Page, cardId: string) => {
  const t = await page.locator(`.react-flow__node[data-id="${cardId}"]`).evaluate((el) => (el as HTMLElement).style.transform);
  const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(t)!;
  return { x: Number(m[1]), y: Number(m[2]) };
};

const cardId = async (page: Page, kind = 'note') => {
  const attr = await cards(page, kind).first().getAttribute('data-testid');
  return attr!.replace('card-', '');
};

test.describe('two browser tabs on one board', () => {
  test('add, edit, move, link: both tabs agree', async ({ browser }) => {
    const id = board();
    const a = await (await browser.newContext()).newPage();
    const b = await (await browser.newContext()).newPage();
    await open(a, id, 'Ayla');
    await open(b, id, 'Berk');

    // add
    await a.getByTestId('add-note').click();
    await expect(cards(a)).toHaveCount(1);
    await expect(cards(b)).toHaveCount(1);

    // edit text in A, see it in B
    await a.getByLabel('Note text').fill('hello from A');
    await expect(b.getByLabel('Note text')).toHaveValue('hello from A');

    // move in A by dragging the card header, see the same position in B
    const note = await cardId(a);
    const head = a.locator(`[data-testid="card-${note}"] .card-head`);
    const box = (await head.boundingBox())!;
    await a.mouse.move(box.x + 20, box.y + 8);
    await a.mouse.down();
    await a.mouse.move(box.x + 120, box.y + 90, { steps: 12 });
    await a.mouse.move(box.x + 180, box.y + 140, { steps: 12 });
    await a.mouse.up();
    await expect.poll(async () => JSON.stringify(await position(b, note))).toBe(JSON.stringify(await position(a, note)));
    const moved = await position(b, note);
    expect(moved.x !== 0 || moved.y !== 0).toBe(true);
    await expect(b.getByLabel('Note text')).toHaveValue('hello from A'); // the move did not touch the text

    // card + edge in one transaction
    await a.locator(`[data-testid="card-${note}"] .card-head`).click();
    await a.getByTestId('add-linked').click();
    await expect(cards(a)).toHaveCount(2);
    await expect(cards(b)).toHaveCount(2);
    await expect(a.locator('.react-flow__edge')).toHaveCount(1);
    await expect(b.locator('.react-flow__edge')).toHaveCount(1);

    // to-do: item added in B appears in A
    await b.getByTestId('add-todo').click();
    await expect(cards(a, 'todo')).toHaveCount(1);
    await b.getByLabel('New to-do item').fill('write tests');
    await b.getByLabel('New to-do item').press('Enter');
    await expect(a.getByText('write tests')).toBeVisible();
    await b.getByLabel('Done: write tests').check();
    await expect(a.getByLabel('Done: write tests')).toBeChecked();
  });

  test('presence and cursors travel but are not stored', async ({ browser }) => {
    const id = board();
    const a = await (await browser.newContext()).newPage();
    const b = await (await browser.newContext()).newPage();
    await open(a, id, 'Ayla');
    await open(b, id, 'Berk');
    await expect(a.locator('.peer')).toHaveCount(2);
    for (let i = 0; i < 10; i++) await a.mouse.move(400 + i * 15, 300 + i * 8);
    await expect(b.getByTestId('cursor-Ayla')).toBeVisible();
    await b.close();
    await expect(a.locator('.peer')).toHaveCount(1);
    await expect(a.getByTestId('cursor-Berk')).toHaveCount(0);
  });

  test('delete races with edit: the card stays deleted on both sides', async ({ browser }) => {
    const id = board();
    const a = await (await browser.newContext()).newPage();
    const b = await (await browser.newContext()).newPage();
    await open(a, id, 'Ayla');
    await open(b, id, 'Berk');
    await a.getByTestId('add-note').click();
    await expect(cards(b)).toHaveCount(1);
    const note = await cardId(a);

    // B loses its connection and edits while A deletes: a true concurrent conflict.
    await b.evaluate(() => window.__pano.offline());
    await expect(b.getByTestId('status')).toHaveAttribute('data-status', 'offline');
    await b.getByLabel('Note text').fill('B edited offline');
    await b.locator(`[data-testid="card-${note}"] .card-head`).click(); // blur: queued
    await a.locator(`[data-testid="card-${note}"] .card-head`).click();
    await a.keyboard.press('Delete');
    await expect(cards(a)).toHaveCount(0);

    await b.evaluate(() => window.__pano.online());
    await expect(b.getByTestId('status')).toHaveAttribute('data-status', 'online');
    await expect(cards(b)).toHaveCount(0); // B's edit did not bring it back
    await expect(a.getByTestId('status')).toHaveText(/online$/); // nothing left unsent
    await expect(b.getByTestId('status')).toHaveText(/^online$/);

    // a fresh visitor sees an empty board too: the server state agrees
    const c = await (await browser.newContext()).newPage();
    await open(c, id, 'Cem');
    await expect(cards(c)).toHaveCount(0);
  });

  test('move and edit made at the same time both survive', async ({ browser }) => {
    const id = board();
    const a = await (await browser.newContext()).newPage();
    const b = await (await browser.newContext()).newPage();
    await open(a, id, 'Ayla');
    await open(b, id, 'Berk');
    await a.getByTestId('add-note').click();
    await expect(cards(b)).toHaveCount(1);
    const note = await cardId(a);

    await b.evaluate(() => window.__pano.offline());
    await expect(b.getByTestId('status')).toHaveAttribute('data-status', 'offline');
    await b.getByLabel('Note text').fill('typed while offline');
    await b.locator(`[data-testid="card-${note}"] .card-head`).click();

    const head = a.locator(`[data-testid="card-${note}"] .card-head`);
    const box = (await head.boundingBox())!;
    await a.mouse.move(box.x + 20, box.y + 8);
    await a.mouse.down();
    await a.mouse.move(box.x + 160, box.y + 120, { steps: 15 });
    await a.mouse.up();
    const target = await position(a, note);

    await b.evaluate(() => window.__pano.online());
    await expect(b.getByTestId('status')).toHaveAttribute('data-status', 'online');
    for (const p of [a, b]) {
      await expect(p.getByLabel('Note text')).toHaveValue('typed while offline');
      await expect.poll(async () => JSON.stringify(await position(p, note))).toBe(JSON.stringify(target));
    }
  });

  test('a reload brings the board back from the server', async ({ browser }) => {
    const id = board();
    const a = await (await browser.newContext()).newPage();
    await open(a, id, 'Ayla');
    await a.getByTestId('add-note').click();
    await a.getByLabel('Note text').fill('persisted');
    await a.locator('.card-head').click(); // blur flushes the last keystrokes
    await expect(a.getByTestId('status')).toHaveText(/^online$/);
    await a.reload();
    await expect(a.getByLabel('Note text')).toHaveValue('persisted');
  });
});
