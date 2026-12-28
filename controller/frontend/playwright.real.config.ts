// Browser tests against the real controller API and PostgreSQL, with the demo
// data (SEED_DEMO). The phone system, transcriber and log reader are not
// started. Needs an empty database reachable through PGHOST, PGPORT,
// PGDATABASE, PGUSER and PGPASSWORD. Run with `npm run test:e2e:real`
// (build ../backend first).
import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

const PORT = 5175;
// The dev server proxies /api/v1 to this port (vite.config.ts).
const API_PORT = 3100;

// Made up for each run. Set on process.env so the test workers see the same values.
process.env.E2E_ADMIN_PASSWORD ||= randomBytes(12).toString('hex');

export default defineConfig({
  testDir: 'e2e-real',
  forbidOnly: !!process.env.CI,
  // No retries: the first sign-in changes the database.
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node dist/index.js',
      cwd: '../backend',
      url: `http://localhost:${API_PORT}/health`,
      reuseExistingServer: false,
      env: {
        PORT: String(API_PORT),
        MIGRATIONS_DIR: '../../migrations',
        SEED_DEMO: 'true',
        // No phone system in this run: a closed local port, so it fails at once.
        PBX_BASE_URL: 'http://127.0.0.1:9',
        ADMIN_PASSWORD: process.env.E2E_ADMIN_PASSWORD,
        JWT_SECRET: randomBytes(32).toString('hex'),
        INTERNAL_API_TOKEN: randomBytes(32).toString('hex'),
      },
    },
    {
      command: `npx vite --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: false,
    },
  ],
});
