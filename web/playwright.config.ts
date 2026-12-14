import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:5173', channel: process.env.PW_CHANNEL || undefined },
  webServer: [
    { command: './e2e/start-server.sh', url: 'http://127.0.0.1:8787/healthz', reuseExistingServer: false, timeout: 120_000 },
    { command: 'npx vite --host 127.0.0.1 --port 5173', url: 'http://127.0.0.1:5173', reuseExistingServer: false, timeout: 60_000 },
  ],
});
