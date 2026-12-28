// First sign-in against the real server: the given password has to be replaced
// before anything else is allowed, then every console page opens.
import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';

const email = 'admin@intercom.local';
// What the console asks for from the parts this run does not start.
const notRunning = /^(500 \/api\/v1\/live(\/stream)?|503 \/api\/v1\/system\/logs\/[a-z-]+)$/;

test('the server insists on a new password, then every page loads', async ({ page }) => {
  test.slow();
  const given = process.env.E2E_ADMIN_PASSWORD!;
  const chosen = randomBytes(12).toString('hex');
  const crashes: string[] = [];
  const failed: string[] = [];
  // Requests still in flight. Not networkidle: the console keeps the live status feed open.
  const pending = new Set<unknown>();
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith('/api/') && !path.startsWith('/api/v1/live')) pending.add(r);
  });
  page.on('requestfinished', (r) => pending.delete(r));
  page.on('requestfailed', (r) => pending.delete(r));
  page.on('pageerror', (e) => crashes.push(e.message));
  page.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    const got = `${r.status()} ${path}`;
    if (r.status() >= 400 && path.startsWith('/api/') && !notRunning.test(got)) failed.push(got);
  });

  const signIn = async (password: string) => {
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };
  const groups = async () => (await page.request.get('/api/v1/groups')).status();

  await page.goto('/');
  await signIn(given);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  expect(await groups(), 'other requests before the change').toBe(403);

  await page.getByLabel('Current password').fill(given);
  await page.getByLabel('New password (12 characters or more)').fill(chosen);
  await page.getByLabel('New password again').fill(chosen);
  failed.length = 0;
  await page.getByRole('button', { name: 'Save and continue' }).click();

  const nav = page.getByRole('navigation', { name: 'Console', exact: true });
  await expect(nav).toBeVisible();
  expect(await groups(), 'the same request after the change').toBe(200);

  const pages: [string, string | RegExp][] = [
    ['People', 'Director'], ['Groups', 'Studio Floor'], ['Conversations', /./], ['Settings', /./],
    ['Health', /./], ['Audit', email], ['Backups', /./], ['Live', /./],
  ];
  for (const [name, content] of pages) {
    await test.step(name, async () => {
      await nav.getByRole('button', { name, exact: true }).click();
      await expect(page.locator('main').getByRole('heading', { level: 1, name: new RegExp(`^${name}\\b`) })).toBeVisible();
      await expect(page.locator('main')).toContainText(content);
      await expect.poll(() => pending.size, { message: 'page requests still open' }).toBe(0);
    });
  }
  expect(crashes).toEqual([]);
  expect(failed).toEqual([]);

  // The given password no longer works; the chosen one does, with no second change.
  await page.context().clearCookies();
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto('/');
  await signIn(given);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(nav).toHaveCount(0);
  await signIn(chosen);
  await expect(nav).toBeVisible();
});
