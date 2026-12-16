import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    env: {
      NODE_ENV: 'test',
      LOGIN_RATE_LIMIT_MAX: '100000',
      CHROMIUM_PATH: process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium',
      DB_NAME: 'octorin_test',
      OWNER_DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/octorin_test',
    },
    globalSetup: ['./test/globalSetup.ts'],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
