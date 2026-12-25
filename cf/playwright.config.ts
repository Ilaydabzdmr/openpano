import { defineConfig } from '@playwright/test';

// Yerel wrangler dev (DO + R2 miniflare) üzerinde iki sekmeli deneme. Her çalıştırmada temiz veri.
const PORT = process.env.PW_PORT || '8788';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, channel: process.env.PW_CHANNEL || undefined },
  webServer: {
    command: `rm -rf .e2e-data && npm run build && wrangler dev --port ${PORT} --persist-to .e2e-data --var DEV_AUTH:1 --var SUPABASE_URL: --var SUPABASE_PUBLISHABLE_KEY: --var JWT_SECRET:e2e-anahtari`,
    url: `http://127.0.0.1:${PORT}/api/healthz`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
