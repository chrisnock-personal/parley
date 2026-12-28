// Sign in, change the given password, then open every console page.
// Any page error, console error or unmocked API call fails the test.
// Sample data only; the controller API is mocked in the browser.
import { test, expect, Route } from '@playwright/test';

const now = '2026-12-20T09:00:00.000Z';
const user = { id: 'a1', email: 'admin@example.net', role: 'admin' };
const person = { id: 'u1', name: 'Sample Person', extension: '2101', enabled: true, siprec_enabled: false, group_count: 1, key_count: 0 };
const group = { id: 'g1', name: 'Sample group', description: null, mode: 'talkback', ptt_default: true, dial_code: '101', transcribe_enabled: true, chat_enabled: true, holder_count: 1 };

const replies: Record<string, unknown> = {
  'GET /directory-users': [person],
  'GET /directory-users/u1/buttons': [],
  'GET /groups': [group],
  'GET /groups/retention-default': { days: 30 },
  'GET /groups/g1/holders': [],
  'GET /live': { registrations: [], calls: [], talking: [] },
  'GET /live/mute-all': [],
  'GET /conversations': { total: 1, lines: [{ kind: 'typed', id: 'l1', at: now, group: '101', group_name: 'Sample group', extension: '2101', name: 'Sample Person', text: 'Sample line of chat' }] },
  'GET /conversations/summaries': { enabled: false, summaries: [] },
  'GET /settings': {
    siprec_srs_uri: null, transcript_retention_days: 30, archive_enabled: false,
    archive_transfer: { type: 'local', path: 'transcripts' }, summaries_enabled: false,
    shift_starts: ['06:00'], shift_timezone: 'UTC', shift_names: {}, backup_recipient: null, archive_last_error: null,
  },
  'GET /settings/tls': { uploaded: null, serving: null },
  'GET /admin/control-clients': [],
  'GET /system/health': {
    timestamp: now,
    backend: { uptime_seconds: 60, uptime_human: '1m', memory_mb: 50, memory_total_mb: 100, node_version: 'v22' },
    host: { hostname: 'sample-host', platform: 'linux', arch: 'x64' },
    system: { cpu_pct: 3, cpu_count: 2, mem_used_mb: 500, mem_total_mb: 1000, mem_free_mb: 500, mem_used_pct: 50,
      disk_used_mb: 1000, disk_total_mb: 10000, disk_free_mb: 9000, disk_used_pct: 10 },
    endpoints: [],
    pbx_core: { reachable: true, registrations: 0, calls: 0 },
    database: { size: '10 MB', active_queries: 0, table_sizes: [] },
  },
  'GET /system/config-warnings': { warnings: [] },
  'GET /system/audit': { rows: [], total: 0, limit: 500, offset: 0 },
  'GET /admin/backup/info': { db_size: '1 MB', counts: { endpoints: 0, groups: 1, directory_users: 1, sessions: 0, audit_log: 0 } },
  'GET /admin/db/stats': { tables: [], db_size: '1 MB', db_size_bytes: 1048576 },
};

test('sign in, change the password and open every page without errors', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });

  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/v1', '');
    const call = `${req.method()} ${path}`;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (call === 'POST /auth/login') return json({ token: 'sample-token', user: { ...user, password_changed: false } });
    if (call === 'POST /auth/change-password') return json({ ok: true });
    if (call === 'GET /live/stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"registrations":[],"calls":[],"talking":[]}\n\n' });
    }
    if (path.startsWith('/system/logs/')) return json({ service: path.split('/').pop(), lines: ['INFO started'], errors: [] });
    if (call in replies) return json(replies[call]);
    problems.push(`unmocked API call: ${call}`);
    return json([]);
  });

  await page.goto('/');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill('sample-given-password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await page.getByLabel('Current password').fill('sample-given-password');
  await page.getByLabel('New password (12 characters or more)').fill('sample-new-password');
  await page.getByLabel('New password again').fill('sample-new-password');
  await page.getByRole('button', { name: 'Save and continue' }).click();

  const nav = page.getByRole('navigation', { name: 'Console', exact: true });
  for (const name of ['People', 'Groups', 'Conversations', 'Settings', 'Health', 'Audit', 'Backups', 'Live']) {
    await test.step(name, async () => {
      await nav.getByRole('button', { name, exact: true }).click();
      await expect(page.locator('main').getByRole('heading', { level: 1, name: new RegExp(`^${name}\\b`) })).toBeVisible();
      await page.waitForLoadState('networkidle');
    });
  }
  expect(problems).toEqual([]);
});
