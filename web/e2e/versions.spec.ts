import { expect, test, type Page } from '@playwright/test';

const board = () => `v${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

const open = async (page: Page, id: string, name: string, extra = '') => {
  await page.goto(`/?board=${id}&name=${name}${extra}`);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'online');
};

const notes = (page: Page) => page.locator('.react-flow__node [data-kind="note"]');

const openHistory = async (page: Page) => {
  if (!(await page.getByTestId('history-panel').isVisible())) await page.getByTestId('history-toggle').click();
  await expect(page.getByTestId('history-panel')).toBeVisible();
};

test.describe('version history in two tabs', () => {
  test('A commits, B edits, A deletes, A reverts: both tabs converge on the commit', async ({ browser }) => {
    const id = board();
    const a = await (await browser.newContext()).newPage();
    const b = await (await browser.newContext()).newPage();
    await open(a, id, 'Ayla');
    await open(b, id, 'Berk');

    await a.getByTestId('add-note').click();
    await a.getByLabel('Note text').fill('v1 text');
    await expect(b.getByLabel('Note text')).toHaveValue('v1 text');

    await openHistory(a);
    await a.getByTestId('commit-message').fill('ilk taslak');
    await a.getByTestId('commit-btn').click();
    await expect(a.getByTestId('log-entry')).toHaveCount(1);
    await expect(a.getByTestId('log-entry')).toContainText('ilk taslak');

    // B changes the text; then A deletes the card: the board now differs from the commit
    await b.getByLabel('Note text').fill('B changed it');
    await expect(a.getByLabel('Note text')).toHaveValue('B changed it');
    const cardHead = a.locator('.react-flow__node .card-head').first();
    await cardHead.click();
    await a.keyboard.press('Delete');
    await expect(notes(a)).toHaveCount(0);
    await expect(notes(b)).toHaveCount(0);

    // click the commit: the diff summary says what differs, then go back to it
    await a.getByTestId('log-entry').first().click();
    await expect(a.getByTestId('diff-summary')).toContainText('1 silindi');
    await a.getByTestId('revert-btn').click();

    for (const page of [a, b]) {
      await expect(notes(page)).toHaveCount(1);
      await expect(page.getByLabel('Note text')).toHaveValue('v1 text');
    }
    // the revert is itself a commit; the old one is still there
    await expect(a.getByTestId('log-entry')).toHaveCount(2);
    // a fresh visitor sees the same
    const c = await (await browser.newContext()).newPage();
    await open(c, id, 'Cem');
    await expect(c.getByLabel('Note text')).toHaveValue('v1 text');
  });

  test('a branch is its own live board: edits there do not reach main', async ({ browser }) => {
    const id = board();
    const a = await (await browser.newContext()).newPage();
    const b = await (await browser.newContext()).newPage();
    await open(a, id, 'Ayla');
    await open(b, id, 'Berk');
    await a.getByTestId('add-note').click();
    await expect(notes(b)).toHaveCount(1);

    await openHistory(a);
    await a.getByTestId('branch-name').fill('deneme');
    await a.getByTestId('branch-create').click();
    await expect(a.getByTestId('branch-tag').first()).toHaveText('deneme');
    await expect(a).toHaveURL(/branch=deneme/);
    await expect(a.getByTestId('status')).toHaveAttribute('data-status', 'online');
    await expect(notes(a)).toHaveCount(1); // the branch starts as a copy

    await a.getByTestId('add-note').click();
    await expect(notes(a)).toHaveCount(2);
    await expect(notes(b)).toHaveCount(1); // main did not change

    // back to main from the panel
    await openHistory(a);
    await a.getByTestId('branch-select').selectOption('main');
    await expect(a).not.toHaveURL(/branch=/);
    await expect(notes(a)).toHaveCount(1);

    // and a new tab can open the branch directly
    const c = await (await browser.newContext()).newPage();
    await open(c, id, 'Cem', '&branch=deneme');
    await expect(notes(c)).toHaveCount(2);
  });

  test('a commit in one tab shows up in the other tab\'s history panel without reloading', async ({ browser }) => {
    const id = board();
    const a = await (await browser.newContext()).newPage();
    const b = await (await browser.newContext()).newPage();
    await open(a, id, 'Ayla');
    await open(b, id, 'Berk');
    await a.getByTestId('add-note').click();
    await openHistory(b);
    await expect(b.getByTestId('log-entry')).toHaveCount(0);

    await openHistory(a);
    await a.getByTestId('commit-message').fill('canli kayit');
    await a.getByTestId('commit-btn').click();
    await expect(b.getByTestId('log-entry')).toHaveCount(1);
    await expect(b.getByTestId('log-entry')).toContainText('canli kayit');

    // a branch opened in A appears in B's branch list too
    await a.getByTestId('branch-name').fill('yeni');
    await a.getByTestId('branch-create').click();
    await expect(b.getByTestId('branch-select').locator('option[value="yeni"]')).toHaveCount(1);
  });

  test('a merge conflict is resolved field by field in the panel', async ({ browser }) => {
    const id = board();
    const a = await (await browser.newContext()).newPage();
    await open(a, id, 'Ayla');
    await a.getByTestId('add-note').click();
    await a.getByLabel('Note text').fill('base');
    await openHistory(a);
    await a.getByTestId('commit-btn').click();
    await expect(a.getByTestId('log-entry')).toHaveCount(1);

    // branch "dal" changes the text; main changes it differently
    await a.getByTestId('branch-name').fill('dal');
    await a.getByTestId('branch-create').click();
    await expect(a).toHaveURL(/branch=dal/);
    await expect(a.getByTestId('status')).toHaveAttribute('data-status', 'online');
    await a.getByLabel('Note text').fill('from dal');
    await openHistory(a);
    await a.getByTestId('commit-btn').click();
    await a.getByTestId('branch-select').selectOption('main');
    await expect(a).not.toHaveURL(/branch=/);
    await expect(a.getByLabel('Note text')).toHaveValue('base');
    await a.getByLabel('Note text').fill('from main');
    await openHistory(a);
    await a.getByTestId('commit-btn').click();

    await a.getByTestId('merge-from').selectOption('dal');
    await a.getByTestId('merge-btn').click();
    await expect(a.getByTestId('conflicts')).toBeVisible();
    await expect(a.getByTestId('conflict').first()).toContainText('from main');
    await expect(a.getByTestId('conflict').first()).toContainText('from dal');
    await expect(a.getByTestId('apply-picks')).toBeDisabled();
    await a.getByTestId('pick-theirs').first().check();
    await a.getByTestId('apply-picks').click();
    await expect(a.getByTestId('conflicts')).toHaveCount(0);
    await expect(a.getByTestId('history-note')).toContainText('Birleştirildi');
    await expect(a.getByLabel('Note text')).toHaveValue('from dal');
  });
});
