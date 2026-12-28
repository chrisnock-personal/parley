// GH #95: Live screen on a phone. Empty call panels share one card, each person
// shows the word Online or Offline, and long names do not make tiles uneven.
// Sample data only; the controller API is mocked in the browser.
import { test, expect, Route, Page } from '@playwright/test';

const users = [
  { id: 'u1', name: 'Sample Audio Engineer With A Very Long Name', extension: '301', enabled: true },
  { id: 'u2', name: 'Sample Ops', extension: '302', enabled: true },
];

async function openLive(page: Page) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/live')) return json({ registrations: [{ extension: '301' }], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    if (path.endsWith('/directory-users')) return json(users);
    return json([]);
  });
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'sample-token'));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Live' })).toBeVisible();
}

for (const width of [360, 390, 1280]) {
  test(`empty calls, presence words and even tiles at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openLive(page);
    await expect(page.getByRole('heading', { name: 'Calls in progress' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Direct calls' })).toHaveCount(0);
    const groupsBox = await page.getByText('Groups in use: no group calls right now.').boundingBox();
    const directBox = await page.getByText('Direct calls: none right now.').boundingBox();
    expect(Math.abs(groupsBox!.y - directBox!.y)).toBeLessThanOrEqual(1);

    const tiles = page.locator('.c-person');
    await expect(tiles.nth(0)).toContainText('Online');
    await expect(tiles.nth(1)).toContainText('Offline');
    const [a, b] = [await tiles.nth(0).boundingBox(), await tiles.nth(1).boundingBox()];
    expect(Math.abs(a!.height - b!.height)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `test-results/live-95-${width}.png`, fullPage: true });
  });
}
