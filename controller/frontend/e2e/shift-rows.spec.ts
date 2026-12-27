// GH #102: a shift row with no time, or a time used twice, must be refused with
// a message on Save. It used to be dropped and reported as "Settings saved."
import { test, expect, Route } from '@playwright/test';

const settings = {
  siprec_srs_uri: null, transcript_retention_days: 30, archive_enabled: false,
  archive_transfer: { type: 'local', path: 'transcripts' }, summaries_enabled: false,
  shift_starts: ['06:00', '14:00'], shift_timezone: 'UTC', shift_names: {}, backup_recipient: null,
  archive_last_error: null,
};

async function openSettings(page: import('@playwright/test').Page) {
  const saves: string[] = [];
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    if (path.endsWith('/settings') && route.request().method() !== 'GET') {
      saves.push(route.request().postData() ?? '');
      return json(settings);
    }
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/settings')) return json(settings);
    if (path.endsWith('/settings/tls')) return json({ uploaded: null, serving: null });
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    return json([]);
  });
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'sample-token'));
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Console' }).getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  return saves;
}

test('two shifts at the same time are refused, not merged', async ({ page }) => {
  const saves = await openSettings(page);
  const times = page.getByLabel('Start time');
  await times.nth(1).fill('06:00');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.error-banner')).toContainText('Two shifts start at the same time');
  await expect(page.getByText('Settings saved.')).toHaveCount(0);
  expect(saves).toEqual([]);
});

test('a shift row with no time is refused, not dropped', async ({ page }) => {
  const saves = await openSettings(page);
  await page.getByRole('button', { name: '+ Add a time' }).click();
  await page.getByLabel('Start time').nth(2).fill('');
  await page.getByLabel('Shift name').nth(2).fill('Cover');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.error-banner')).toContainText('Every shift needs a start time');
  await expect(page.getByText('Settings saved.')).toHaveCount(0);
  expect(saves).toEqual([]);
});
