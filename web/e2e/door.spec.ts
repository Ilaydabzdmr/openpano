import { expect, test } from '@playwright/test';
import { open, SERVER, signIn } from './auth';

const uid = () => Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);

// Names are fresh per test so nobody is the server's first account (an administrator who walks in).
test('a stranger knocks, the owner lets them in from the inbox', async ({ browser }) => {
  const id = `d${uid()}`;
  const ownerName = `own${uid()}`.slice(0, 24);
  const guestName = `gst${uid()}`.slice(0, 24);
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await open(a, id, ownerName);
  await a.getByTestId('add-note').click();
  await expect(a.locator('.react-flow__node [data-kind="note"]')).toHaveCount(1);

  await signIn(b, guestName);
  await b.goto(`/?board=${id}`);
  await expect(b.getByTestId('door')).toBeVisible();
  await expect(b.locator('.react-flow__node')).toHaveCount(0); // nothing of the board is shown
  await b.getByTestId('door-knock').click();
  await expect(b.getByTestId('door-waiting')).toBeVisible();

  const item = a.getByTestId('knock-item');
  await expect(item).toContainText(guestName);
  await item.getByTestId('knock-admit').click();

  await expect(b.getByTestId('status')).toHaveAttribute('data-status', 'online');
  await expect(b.locator('.react-flow__node [data-kind="note"]')).toHaveCount(1);
  await expect(a.getByTestId('knock-inbox')).toHaveCount(0);
  // presence shows real usernames
  await expect(a.locator('.peer').filter({ hasText: guestName.slice(0, 2).toUpperCase() })).toHaveCount(1);
});

test('the owner turns a knock down and the visitor sees it, then can knock again', async ({ browser }) => {
  const id = `d${uid()}`;
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await open(a, id, `own${uid()}`.slice(0, 24));
  await signIn(b, `gst${uid()}`.slice(0, 24));
  await b.goto(`/?board=${id}`);
  await b.getByTestId('door-knock').click();
  await a.getByTestId('knock-deny').click();
  await expect(b.getByTestId('door-rejected')).toBeVisible();
  await expect(b.locator('.react-flow__node')).toHaveCount(0);
  await b.getByTestId('door-knock').click();
  await expect(a.getByTestId('knock-item')).toHaveCount(1);
});

test('someone not signed in gets the sign-in screen and no board data', async ({ page, request }) => {
  const id = `d${uid()}`;
  await page.goto(`/?board=${id}`);
  await expect(page.getByTestId('login')).toBeVisible();
  await expect(page.getByTestId('status')).toHaveCount(0);
  const res = await request.get(`${SERVER}/api/blobs/${'0'.repeat(64)}?board=${id}`);
  expect(res.status()).toBe(401);
});

test('signing in from the page works', async ({ page }) => {
  const name = `usr${uid()}`.slice(0, 24);
  await page.goto('/');
  await page.getByTestId('login').waitFor();
  const reg = page.getByRole('button', { name: /register/i });
  if (await reg.count()) await reg.click();
  await page.getByTestId('login-user').fill(name);
  await page.getByTestId('login-pass').fill(`pass-${name}-1234`);
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('whoami')).toContainText(name);
});
