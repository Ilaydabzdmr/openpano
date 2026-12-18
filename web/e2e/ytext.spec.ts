import { expect, test, type Page } from '@playwright/test';

const open = async (page: Page, id: string, name: string) => {
  await page.goto(`/?board=${id}&name=${name}`);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'online');
};

test.skip(!process.env.PANO_YTEXT, 'needs the server started with -ytext: PANO_YTEXT=1');
test('two tabs typing in one note at the same time both survive', async ({ browser }) => {
  const id = `y${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await open(a, id, 'Ayla');
  await open(b, id, 'Berk');
  await a.getByTestId('add-note').click();
  const ta = a.getByLabel('Note text');
  const tb = b.getByLabel('Note text');
  await expect(tb).toBeVisible();

  await ta.fill('start: ');
  await expect(tb).toHaveValue('start: ');

  // both go offline-ish by typing without waiting for each other
  await ta.focus();
  await ta.press('Home');
  await tb.focus();
  await tb.press('End');
  await Promise.all([ta.pressSequentially('AAAA', { delay: 20 }), tb.pressSequentially('BBBB', { delay: 20 })]);

  await expect(async () => {
    const va = await ta.inputValue();
    const vb = await tb.inputValue();
    expect(va).toBe(vb);
    expect(va).toContain('AAAA');
    expect(va).toContain('BBBB');
    expect(va).toContain('start: ');
  }).toPass({ timeout: 10_000 });

  // a tab opened later gets the same text, and a reload keeps it
  await b.reload();
  await expect(b.getByTestId('status')).toHaveAttribute('data-status', 'online');
  await expect(b.getByLabel('Note text')).toHaveValue(await ta.inputValue());
});
