// GH #103: a number box in Settings can be cleared and retyped. It used to jump
// to 1 (or 22, 90) on each keystroke, so 90 became 190 and an empty box saved 1 day.
import { test, expect, Route } from '@playwright/test';

const base = {
  siprec_srs_uri: null, transcript_retention_days: 30, archive_enabled: false,
  archive_transfer: { type: 'local', path: 'transcripts' }, summaries_enabled: false,
  shift_starts: ['06:00'], shift_timezone: 'UTC', shift_names: {}, backup_recipient: null,
  archive_last_error: null,
};

async function openSettings(page: import('@playwright/test').Page, body = base, extra: { people?: unknown[]; controlPosts?: Record<string, unknown>[] } = {}) {
  const saves: Record<string, unknown>[] = [];
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    if (path.endsWith('/admin/control-clients') && route.request().method() === 'POST') {
      extra.controlPosts?.push(JSON.parse(route.request().postData() ?? '{}'));
      return json({ id: 'c1', token: 'tok-test-123' });
    }
    if (path.endsWith('/directory-users') && route.request().method() === 'GET') return json(extra.people ?? []);
    if (path.endsWith('/settings') && route.request().method() !== 'GET') {
      saves.push(JSON.parse(route.request().postData() ?? '{}'));
      return json(body);
    }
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
  return saves;
}

test('a cleared Keep for box can be retyped and saves what was typed', async ({ page }) => {
  const saves = await openSettings(page);
  const box = page.getByLabel(/Keep for/);
  await box.fill('');
  await expect(box).toHaveValue('');
  await box.fill('90');
  await expect(box).toHaveValue('90');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  expect(saves[0].transcript_retention_days).toBe(90);
});

test('an empty Keep for box is refused, not saved as 1 day', async ({ page }) => {
  const saves = await openSettings(page);
  await page.getByLabel(/Keep for/).fill('');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.error-banner')).toContainText('Keep for must be a whole number of days');
  expect(saves).toEqual([]);
});

test('an empty SCP port is refused, not replaced with 22', async ({ page }) => {
  const saves = await openSettings(page, {
    ...base, archive_enabled: true,
    archive_transfer: { type: 'scp', path: 'archive', host: 'archive.example.net', user: 'parley', port: 2222 },
  });
  const port = page.getByLabel('Port');
  await expect(port).toHaveValue('2222');
  await port.fill('');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.error-banner')).toContainText('The SCP port must be a number from 1 to 65535');
  expect(saves).toEqual([]);
  await port.fill('2200');
  await expect(port).toHaveValue('2200');
});

test('the token "Expires in" box can be cleared, retyped and sends what was typed', async ({ page }) => {
  const controlPosts: Record<string, unknown>[] = [];
  await openSettings(page, base, {
    people: [{ id: 'u2', name: 'Desk One', extension: '201', enabled: true }],
    controlPosts,
  });
  await page.getByLabel('Name', { exact: true }).fill('Desk tablet');
  await page.getByLabel('Desk user').selectOption('u2');
  await page.getByLabel('Join groups').check();
  const days = page.getByLabel(/Expires in/);
  await expect(days).toHaveValue('90');
  await days.fill('');
  await expect(days).toHaveValue('');
  await page.getByRole('button', { name: 'Issue token' }).click();
  await expect(page.locator('.error-banner')).toContainText('Expires in must be a whole number of days, 1 to 90');
  expect(controlPosts).toEqual([]);
  await days.fill('30');
  await expect(days).toHaveValue('30');
  await page.getByRole('button', { name: 'Issue token' }).click();
  await expect(page.getByText('tok-test-123')).toBeVisible();
  expect(controlPosts[0].days).toBe(30);
});
