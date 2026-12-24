// The Backups page "Create archive" form, with the API mocked in the browser.
// The archive is only useful with a destination (#99), so the form must
// require one and send it.
import { test, expect, Route, Request } from '@playwright/test';

async function openArchive(page: import('@playwright/test').Page, seen: Request[]) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/admin/db/archive') && route.request().method() === 'POST') {
      seen.push(route.request());
      return json({ ok: true, archive_name: 'parley-archive-sample.sql.gz', size_bytes: 2048, rows: { intercom_sessions: 5 }, transfer: 'Copied to sample' });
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
  await expect(page.getByRole('heading', { name: 'Archive & Remote Transfer' })).toBeVisible();
}

const field = (page: import('@playwright/test').Page, label: string) =>
  page.locator('.field').filter({ has: page.getByText(label, { exact: true }) });

test('the archive form offers no "None" transfer and needs a destination', async ({ page }) => {
  const seen: Request[] = [];
  await openArchive(page, seen);
  const select = field(page, 'Transfer').locator('select');
  const options = await select.locator('option').allTextContents();
  expect(options.join('|')).not.toMatch(/None/);
  expect(options).toHaveLength(2);
  await expect(page.getByRole('button', { name: 'Create archive' })).toBeDisabled();
  await field(page, 'Destination path').locator('input').fill('old-backups/');
  await expect(page.getByRole('button', { name: 'Create archive' })).toBeEnabled();
});

test('SCP needs host, user and path before the archive can run', async ({ page }) => {
  const seen: Request[] = [];
  await openArchive(page, seen);
  await field(page, 'Transfer').locator('select').selectOption('scp');
  await field(page, 'Destination path').locator('input').fill('/srv/archive/');
  const button = page.getByRole('button', { name: 'Create archive' });
  await expect(button).toBeDisabled();
  await field(page, 'Host').locator('input').fill('backup.example.net');
  await expect(button).toBeDisabled();
  await field(page, 'User').locator('input').fill('archive');
  await expect(button).toBeEnabled();
});

test('the request carries the chosen destination', async ({ page }) => {
  const seen: Request[] = [];
  await openArchive(page, seen);
  await field(page, 'Destination path').locator('input').fill('old-backups/');
  await page.getByRole('button', { name: 'Create archive' }).click();
  await expect(page.getByText('created: 5 rows', { exact: false })).toBeVisible();
  expect(seen).toHaveLength(1);
  const body = JSON.parse(seen[0].postData() ?? '{}');
  expect(body.transfer).toEqual({ type: 'local', path: 'old-backups/' });
  expect(body.days).toBe(90);
});
