// Browser tests for the console and the intercom client. They mock the
// controller API (and, for the client, the phone system) in the browser, so they
// need no backend, database or live phone system. Run with `npm run test:e2e`
// (install dependencies in ../../intercom-client first).
import { defineConfig, devices } from '@playwright/test';

const PORT = 5173;
const CLIENT_PORT = 5174;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: `npx vite --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx vite --port ${CLIENT_PORT} --strictPort`,
      cwd: '../../intercom-client',
      url: `http://localhost:${CLIENT_PORT}/intercom-client/`,
      reuseExistingServer: !process.env.CI,
    },
  ],
});
