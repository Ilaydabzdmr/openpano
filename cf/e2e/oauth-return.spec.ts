import { expect } from '@playwright/test';
import { test } from './test';

// Google girişi redirectTo adresine (ana sayfa ya da korumalı bir yol) jetonu URL parçasında taşıyarak döner.
// Supabase sahte; jeton yerel dev girişinden, böylece /api/me gerçekten doğrular.
for (const path of ['/', '/profile']) {
  test(`oauth dönüşü ${path} yolunda oturum açar, yenileyince kalır`, async ({ page, request }) => {
    const { token } = (await (await request.post('/api/dev/login', { data: { name: 'oauth-uye' } })).json()) as { token: string };
    await page.route('**/api/config', (r) => r.fulfill({ json: { devAuth: false, supabaseUrl: 'https://sahte.supabase.co', supabaseKey: 'sahte' } }));
    await page.route('https://sahte.supabase.co/**', (r) =>
      r.fulfill({ headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, json: { id: 'u1', aud: 'authenticated', email: 'uye@example.com', user_metadata: {}, app_metadata: {} } }),
    );
    const exp = Math.floor(Date.now() / 1000) + 3600;
    await page.goto(`${path}#access_token=${token}&expires_at=${exp}&expires_in=3600&refresh_token=sahte&token_type=bearer`);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('pano.token'))).toBe(token);
    await expect(page).toHaveURL((u) => u.pathname === path && !u.hash.includes('access_token'));
    await expect(page).toHaveTitle(path === '/' ? 'openpano' : /.+/);
    await page.reload();
    await expect(page).toHaveURL((u) => u.pathname === path);
    expect(await page.evaluate(() => localStorage.getItem('pano.token'))).toBe(token);
  });
}
