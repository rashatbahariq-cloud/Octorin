import { defineConfig } from 'vitest/config';
import path from 'node:path';
export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  test: { env: { DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://tboo:tboo@127.0.0.1:5432/tboo_test' }, include: ['tests/**/*.test.ts'], globalSetup: ['tests/global-setup.ts'], testTimeout: 30000, fileParallelism: false, pool: 'forks' },
});
