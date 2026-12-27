// The Backups page restore upload, with sample data.
// The API is mocked in the browser, so no database is touched.
import { test, expect, Route, Request } from '@playwright/test';
import { writeFileSync, mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

async function mockApi(page: import('@playwright/test').Page, restoreSeen: Request[]) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/admin/restore')) {
      restoreSeen.push(route.request());
      return json({ ok: true, message: 'Restore completed' });
    }
    if (path.endsWith('/admin/backup/info')) return json({ db_size: '1 MB', counts: { endpoints: 0, groups: 0, directory_users: 0, sessions: 0, audit_log: 0 } });
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/admin/db/stats')) return json({ tables: [], db_size: '1 MB', db_size_bytes: 1048576 });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    return json([]);
  });
}

test('a restore upload is sent as a dump with the app header and reports success', async ({ page }) => {
  const seen: Request[] = [];
  await mockApi(page, seen);
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'sample-token'));
  const dir = mkdtempSync(join(tmpdir(), 'parley-restore-'));
  const dump = join(dir, 'sample.sql');
  writeFileSync(dump, '-- PostgreSQL database dump\nCREATE TABLE public.notes (body text);\n-- PostgreSQL database dump complete\n');

  await page.goto('/');
  await page.getByRole('navigation', { name: 'Console' }).getByRole('button', { name: 'Backups' }).click();
  await expect(page.getByRole('heading', { name: 'Backups' })).toBeVisible();
  await page.locator('input[type=file][accept=".sql"]').setInputFiles(dump);
  await page.locator('dialog.c-confirm').getByRole('button', { name: 'Restore database' }).click();

  await expect(page.getByText('Restore completed')).toBeVisible();
  expect(seen).toHaveLength(1);
  const headers = seen[0].headers();
  expect(headers['content-type']).toBe('application/octet-stream');
  expect(headers['x-parley-request']).toBe('1');
});
