import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// In development the API runs on :8080; in production both apps are served behind the same HTTPS host as the API.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/v1': 'http://127.0.0.1:8080', '/platform': 'http://127.0.0.1:8080' } },
  build: { rollupOptions: { input: { index: resolve(__dirname, 'index.html'), portal: resolve(__dirname, 'portal.html') } } },
});
