import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// In dev the page talks to the Go server directly (ws://localhost:8787); see src/config.ts.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
  test: { include: ['src/**/*.test.ts'] },
});
