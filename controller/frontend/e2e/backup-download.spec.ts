// The Backups page "Download backup" request, with sample data.
// The API is mocked in the browser, so no database is touched.
import { test, expect, Route, Request } from '@playwright/test';

test('a backup download is sent with the app header', async ({ page }) => {
  const seen: Request[] = [];
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/admin/backup') && route.request().method() === 'POST') {
      seen.push(route.request());
      return route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'application/sql', 'Content-Disposition': 'attachment; filename="sample.sql"' },
        body: '-- PostgreSQL database dump\n-- PostgreSQL database dump complete\n',
      });
    }
    if (path.endsWith('/admin/backup/info')) return json({ db_size: '1 MB', counts: { endpoints: 0, groups: 0, directory_users: 0, sessions: 0, audit_log: 0 } });
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/admin/db/stats')) return json({ tables: [], db_size: '1 MB', db_size_bytes: 1048576 });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    return json([]);
  });
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'sample-token'));

  await page.goto('/');
  await page.getByRole('navigation', { name: 'Console' }).getByRole('button', { name: 'Backups' }).click();
  await expect(page.getByRole('heading', { name: 'Backups' })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download backup' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('sample.sql');
  expect(seen).toHaveLength(1);
  expect(seen[0].headers()['x-parley-request']).toBe('1');
});
