// Settings shows the last failed transcript archive run (#104), so a stored
// bad path that makes every run fail is visible, not only in the server log.
import { test, expect, Route } from '@playwright/test';

const settings = (archive_last_error: unknown) => ({
  siprec_srs_uri: null, transcript_retention_days: 30, archive_enabled: true,
  archive_transfer: { type: 'local', path: '../old-transcripts' }, summaries_enabled: false,
  shift_starts: ['06:00'], shift_timezone: 'UTC', shift_names: {}, backup_recipient: null,
  archive_last_error,
});

async function openSettings(page: import('@playwright/test').Page, body: unknown) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/settings')) return json(body);
    if (path.endsWith('/settings/tls')) return json({ uploaded: null, serving: null });
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    return json([]);
  });
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'sample-token'));
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Console' }).getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
}

test('a failed archive run is shown in Settings with its group and reason', async ({ page }) => {
  await openSettings(page, settings({
    group: '1001', message: 'local transfer path must stay within the local archive directory',
    at: '2026-12-24T06:00:00.000Z',
  }));
  const alert = page.getByRole('alert').filter({ hasText: 'The last archive run failed' });
  await expect(alert).toContainText('group 1001');
  await expect(alert).toContainText('local transfer path must stay within the local archive directory');
});

test('no warning when the last archive run did not fail', async ({ page }) => {
  await openSettings(page, settings(null));
  await expect(page.getByRole('heading', { name: 'Encrypt backups and archives' })).toBeVisible();
  await expect(page.getByText('The last archive run failed')).toHaveCount(0);
});
