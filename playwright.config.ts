// Browser tests: the real server + the built React app, driven in Chrome.
// Every run uses a brand-new database in a temp folder — never the shop's data.
import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.E2E_PORT) || 3123;
// Same folder for the runner and its workers (they inherit this env var)
process.env.JILMART_E2E_DIR ||= path.join(os.tmpdir(), `jilmart-e2e-${Date.now()}`);
const DIR = process.env.JILMART_E2E_DIR;

export default defineConfig({
  testDir: 'e2e',
  workers: 1,                     // the tests share one shop, one after another
  fullyParallel: false,
  timeout: 60_000,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: 'chrome',            // the Chrome already installed on the PC / CI runner
    viewport: { width: 1440, height: 900 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run build -w @jilmart/pos && node --import tsx apps/server/src/index.ts',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: String(PORT),
      DB_PATH: path.join(DIR, 'e2e.db'),
      DATA_DIR: DIR,
      BACKUP_DIR: path.join(DIR, 'backups'),
      ANTHROPIC_API_KEY: '',
    },
  },
});
