// GH #94: Live screen. The "Mute others" buttons are not cut off, the card heading
// has room above the rows, and an unreachable SIP core shows as a status bar with
// a word. Sample data only; the controller API is mocked in the browser.
import { test, expect, Route, Page } from '@playwright/test';

const groups = [
  { id: 'g1', name: 'Sample group one', description: null, mode: 'talkback', ptt_default: false, dial_code: '101', transcribe_enabled: false, chat_enabled: false, holder_count: 3 },
  { id: 'g2', name: 'Sample group two', description: null, mode: 'talkback', ptt_default: false, dial_code: '102', transcribe_enabled: false, chat_enabled: false, holder_count: 2 },
];
const users = [{ id: 'u1', name: 'Sample user A', extension: '201', enabled: true }];

async function openLive(page: Page, liveStatus: number) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/live')) return liveStatus === 200 ? json({ registrations: [], calls: [], talking: [] }) : json({ error: 'sample outage' }, liveStatus);
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    if (path.endsWith('/groups')) return json(groups);
    if (path.endsWith('/directory-users')) return json(users);
    return json([]);
  });
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'sample-token'));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Live' })).toBeVisible();
}

for (const width of [390, 1100]) {
  test.describe(`Live screen at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test('mute buttons show their full label and the page does not scroll sideways', async ({ page }) => {
      await openLive(page, 200);
      const buttons = page.getByRole('button', { name: 'Mute others' });
      await expect(buttons).toHaveCount(2);
      for (let i = 0; i < 2; i++) {
        const b = buttons.nth(i);
        await expect(b).toBeVisible();
        const truncated = await b.evaluate((el) => el.scrollWidth > el.clientWidth);
        expect(truncated).toBe(false);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    });

    test('the card heading has room above the first row', async ({ page }) => {
      await openLive(page, 200);
      const heading = await page.getByRole('heading', { name: 'Mute others' }).boundingBox();
      const help = await page.getByText('Pick the people who keep talking').boundingBox();
      const row = await page.getByRole('button', { name: 'Mute others' }).first().boundingBox();
      expect(heading && help && row).toBeTruthy();
      expect(row!.y - (help!.y + help!.height)).toBeGreaterThanOrEqual(12);
    });

    test('an unreachable SIP core shows as a status bar with the word Down', async ({ page }) => {
      await openLive(page, 500);
      const bar = page.getByRole('status');
      await expect(bar).toBeVisible();
      await expect(bar).toContainText('Down');
      await expect(bar).toContainText("Can't reach the SIP core. Calls cannot be placed until it is back.");
    });
  });
}
