// Groups, People, Settings, Health and Audit at 360, 390 and desktop widths, with
// sample data. Names are placeholders (example.net); the API is mocked in the browser.
// Each page must show its content, have no sideways scroll, and raise no page errors.
import { test, expect, Route, Page } from '@playwright/test';

const GROUP = { id: 'g1', name: 'Sample Team', dial_code: '101', mode: 'announce', ptt_default: false, transcribe_enabled: true, chat_enabled: true, holder_count: 0 };
const USER = { id: 'u2', name: 'Ada Example', extension: '2001', email: 'ada@example.net', role: 'member' };

async function mockApi(page: Page) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/groups')) return json([GROUP]);
    if (path.endsWith('/directory/users') || path.endsWith('/users')) return json([USER]);
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    return json([]);
  });
}

const PAGES: { label: string; heading?: RegExp }[] = [
  { label: 'Groups', heading: /^Groups\b/ },
  { label: 'People', heading: /^People\b/ },
  { label: 'Settings' },
  { label: 'Health' },
  { label: 'Audit', heading: /^Audit\b/ },
];

for (const width of [360, 390, 1280]) {
  test.describe(`Screens at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test('each page fits the screen and shows its content', async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(() => localStorage.setItem('intercom_token', 'test-token'));
      await mockApi(page);
      await page.goto('/');
      for (const { label, heading } of PAGES) {
        if (width > 720) {
          await page.getByRole('button', { name: label, exact: true }).click();
        } else {
          await page.locator('nav.c-tabs').getByRole('button', { name: label, exact: true }).click();
        }
        await expect(page.locator('main')).toBeVisible();
        if (heading) {
          await expect(page.locator('main').getByRole('heading', { level: 1, name: heading })).toBeVisible();
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${label} at ${width}px`).toBeLessThanOrEqual(0);
      }
      expect(errors).toEqual([]);
    });
  });
}
