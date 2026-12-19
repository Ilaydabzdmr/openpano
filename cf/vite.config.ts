import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Arayüz web/ altında; derlenince web/dist olur ve wrangler `assets` olarak sunar.
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } } },
});
