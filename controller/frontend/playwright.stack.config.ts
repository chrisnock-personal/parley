// Browser tests against the whole running stack: controller, database, phone
// system and media, with the demo data (SEED_DEMO). The stack is started
// outside Playwright (see the console-full-stack job in
// .github/workflows/checks.yml). Run with `npm run test:e2e:stack`, with
// ADMIN_PASSWORD, E2E_NEW_ADMIN_PASSWORD and DEMO_PASSWORD set.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e-stack',
  forbidOnly: !!process.env.CI,
  // One stack, shared state: one test at a time.
  workers: 1,
  timeout: 180_000,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:8080', trace: 'retain-on-failure' },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      launchOptions: {
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
          '--autoplay-policy=no-user-gesture-required'],
      },
    },
  }],
});
