import { expect, test } from '@playwright/test';

// 1x1 transparent PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test('link card keeps its address, image card shows the uploaded file', async ({ page }) => {
  const id = `k${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  await page.goto(`/?board=${id}&name=Ayla`);
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'online');

  await page.getByTestId('add-link').click();
  await page.getByLabel('Link address').fill('https://example.org/page');
  await page.getByLabel('Link title').fill('Example');
  await page.getByLabel('Link title').blur();
  await expect(page.getByTestId('link-open')).toHaveAttribute('href', 'https://example.org/page');

  await page.getByTestId('upload').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
  const img = page.locator('.card.image img');
  await expect(img).toBeVisible();
  await expect(img).toHaveAttribute('src', /\/api\/blobs\/[0-9a-f]{64}\?board=/);
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);

  // both cards are on the server: a reload brings them back
  await page.reload();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'online');
  await expect(page.getByLabel('Link address')).toHaveValue('https://example.org/page');
  await expect(page.locator('.card.image img')).toBeVisible();

  // a type the server does not accept is refused and no card appears
  await page.getByTestId('upload').setInputFiles({ name: 'x.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') });
  await expect(page.getByTestId('upload-error')).toContainText('not allowed');
  await expect(page.locator('.card.image')).toHaveCount(1);
});
