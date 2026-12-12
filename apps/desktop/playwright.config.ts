// Tests for the desktop app (needs `npm run build -w @jilmart/desktop` first)
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  workers: 1,
  timeout: 120_000,
  reporter: process.env.CI ? 'github' : 'list',
  expect: { timeout: 15_000 },    // first start of Electron on a cold PC is slow
  use: { trace: 'retain-on-failure' },
});
