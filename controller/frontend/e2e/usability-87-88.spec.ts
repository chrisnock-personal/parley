// Usability fixes (#87 confirm, Remove, Danger row, log default; #88 phone layout).
// Sample names and 192.0.2.x addresses only; the API is mocked in the browser.
import { test, expect, Route, Page } from '@playwright/test';

const USERS = [
  { id: 'u1', name: 'Sample Person', extension: '2101', enabled: true, siprec_enabled: false, group_count: 1, key_count: 1 },
  { id: 'u2', name: 'Floor Manager', extension: '2102', enabled: true, siprec_enabled: false, group_count: 0, key_count: 0 },
];
const GROUPS = [
  { id: 'g1', name: 'Floor', description: null, mode: 'talkback', ptt_default: true, dial_code: '101', transcribe_enabled: true, chat_enabled: false, holder_count: 2 },
  { id: 'g2', name: 'Shift', description: null, mode: 'announce', ptt_default: false, dial_code: '102', transcribe_enabled: false, chat_enabled: true, holder_count: 0 },
];
const BUTTONS = [
  { id: 'b1', directory_user_id: 'u1', button_type: 'group', target_extension: null, target_group_id: 'g1', target_group_name: 'Floor', target_group_dial_code: '101', label: null, sort_order: 0 },
];

async function mockApi(page: Page, deleted: string[], role = 'admin') {
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'a1', email: 'sample@example.net', role, password_changed: true } });
    if (path.endsWith('/directory-users') && req.method() === 'GET') return json(USERS);
    if (/\/directory-users\/u1$/.test(path) && req.method() === 'DELETE') { deleted.push(path); return json({ ok: true }); }
    if (path.endsWith('/directory-users/u1/buttons')) return json(BUTTONS);
    if (path.endsWith('/directory-users/u2/buttons')) return json([]);
    if (path.endsWith('/groups')) return json(GROUPS);
    if (path.endsWith('/groups/g1/holders')) return json([]);
    if (path.endsWith('/groups/g1/members')) return json([]);
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    if (path.endsWith('/live/mute-all')) return json([]);
    if (path.endsWith('/system/health')) return json({
      timestamp: '2026-12-27T09:00:00.000Z',
      backend: { uptime_seconds: 60, uptime_human: '1m', memory_mb: 50, memory_total_mb: 100, node_version: 'v22' },
      host: { hostname: 'sample-host', platform: 'linux', arch: 'x64' },
      system: { cpu_pct: 3, cpu_count: 2, mem_used_mb: 500, mem_total_mb: 1000, mem_free_mb: 500, mem_used_pct: 50,
        disk_used_mb: 1000, disk_total_mb: 10000, disk_free_mb: 9000, disk_used_pct: 10 },
      endpoints: [],
      pbx_core: { reachable: true, registrations: 0, calls: 0 },
      database: { size: '10 MB', active_queries: 0, table_sizes: [{ table: 'sample', size: '1 MB', rows: 3, rows_exact: true }] },
    });
    if (path.endsWith('/system/config-warnings')) return json({ warnings: [] });
    if (path.endsWith('/system/logs/controller') || /\/system\/logs\//.test(path))
      return json({ service: 'controller', lines: ['INFO started', 'ERROR sample failure'], errors: ['ERROR sample failure'] });
    return json([]);
  });
}

async function signedIn(page: Page) {
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'test-token'));
}

test.describe('desktop, 1100 px', () => {
  test.use({ viewport: { width: 1100, height: 800 } });

  test('delete uses the styled dialog and names the person; cancel keeps them', async ({ page }) => {
    const deleted: string[] = [];
    let nativeDialogs = 0;
    page.on('dialog', (d) => { nativeDialogs += 1; void d.dismiss(); });
    await signedIn(page);
    await mockApi(page, deleted);
    await page.goto('/');
    await page.getByRole('button', { name: 'People' }).click();
    await page.getByRole('button', { name: /Sample Person/ }).click();

    await page.getByRole('button', { name: 'Delete person' }).click();
    const dlg = page.locator('dialog.c-confirm');
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole('heading')).toHaveText('Delete Sample Person?');
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await expect(dlg).toHaveCount(0);
    expect(deleted).toHaveLength(0);

    await page.getByRole('button', { name: 'Delete person' }).click();
    await page.locator('dialog.c-confirm').getByRole('button', { name: 'Delete Sample Person' }).click();
    await expect.poll(() => deleted.length).toBe(1);
    expect(nativeDialogs).toBe(0);
  });

  test('Remove shows its text on wide screens', async ({ page }) => {
    await signedIn(page);
    await mockApi(page, []);
    await page.goto('/');
    await page.getByRole('button', { name: 'People' }).click();
    await page.getByRole('button', { name: /Sample Person/ }).click();
    const remove = page.getByRole('button', { name: 'Remove Floor' });
    await expect(remove.locator('.c-remove-text')).toBeVisible();
    await expect(remove.locator('.c-remove-x')).toBeHidden();
  });

  test('health logs open on errors and warnings; all lines one click away', async ({ page }) => {
    await signedIn(page);
    await mockApi(page, []);
    await page.goto('/');
    await page.getByRole('button', { name: 'Health' }).click();
    await expect(page.getByRole('button', { name: 'Errors and warnings only' })).toHaveClass(/primary/);
    await expect(page.locator('.log-viewer')).toHaveText('ERROR sample failure');
    await page.getByRole('button', { name: 'All lines' }).click();
    await expect(page.locator('.log-viewer')).toContainText('INFO started');
  });

  test('the sidebar stays and the phone tab bar is hidden', async ({ page }) => {
    await signedIn(page);
    await mockApi(page, []);
    await page.goto('/');
    await expect(page.locator('nav.c-nav')).toBeVisible();
    await expect(page.locator('nav.c-tabs')).toBeHidden();
  });
});

test.describe('phone, 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a non-admin on a phone can still sign out from More', async ({ page }) => {
    await signedIn(page);
    await mockApi(page, [], 'viewer');
    await page.goto('/');
    const tabs = page.locator('nav.c-tabs');
    await expect(tabs).toBeVisible();
    await tabs.getByRole('button', { name: 'More' }).click();
    const sheet = page.locator('#c-more-sheet');
    await expect(sheet.getByRole('button', { name: /Sign out/ })).toBeVisible();
  });

  test('bottom tab bar holds the main pages and More', async ({ page }) => {
    await signedIn(page);
    await mockApi(page, []);
    await page.goto('/');
    const tabs = page.locator('nav.c-tabs');
    await expect(tabs).toBeVisible();
    await expect(tabs.getByRole('button')).toHaveCount(5);   // Live, People, Groups, Conversations, More
    await expect(tabs.getByRole('button', { name: 'More' })).toBeVisible();
    await tabs.getByRole('button', { name: 'More' }).click();
    const sheet = page.locator('#c-more-sheet');
    await expect(sheet.getByRole('button', { name: 'Settings' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Backups' })).toBeVisible();
    await sheet.getByRole('button', { name: 'Health' }).click();
    await expect(page.getByRole('button', { name: 'Errors and warnings only' })).toBeVisible();
  });

  test('Groups: one card per group, lines stacked', async ({ page }) => {
    await signedIn(page);
    await mockApi(page, []);
    await page.goto('/');
    await page.locator('nav.c-tabs').getByRole('button', { name: 'Groups' }).click();
    const row = page.locator('button.c-row.group-cols', { hasText: 'Floor' });
    await expect(row).toBeVisible();
    const tops = await row.evaluate((el) =>
      [...el.children].filter((c) => (c as HTMLElement).offsetParent !== null).map((c) => Math.round(c.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(tops.length);            // every cell on its own line
    await expect(page.locator('.c-row-head.group-cols')).toBeHidden();
  });

  test('People: name and online first; the rest scrolls sideways with an edge', async ({ page }) => {
    await signedIn(page);
    await mockApi(page, []);
    await page.goto('/');
    await page.locator('nav.c-tabs').getByRole('button', { name: 'People' }).click();
    const row = page.locator('button.c-row.people-cols', { hasText: 'Sample Person' });
    await expect(row).toBeVisible();
    const m = await row.evaluate((el) => {
      const cells = [...el.children] as HTMLElement[];
      const left = (i: number) => cells[i].getBoundingClientRect().left;
      const name = cells[0], online = cells[3];
      return { nameFirst: name.getBoundingClientRect().left <= left(1), onlineSecond: online.getBoundingClientRect().left < cells[1].getBoundingClientRect().left };
    });
    expect(m.nameFirst).toBe(true);
    expect(m.onlineSecond).toBe(true);
    const list = page.locator('.c-list-body');
    const scrolls = await list.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === 'auto');
    expect(scrolls).toBe(true);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('Remove is the × with a 44 px hit area', async ({ page }) => {
    await signedIn(page);
    await mockApi(page, []);
    await page.goto('/');
    await page.locator('nav.c-tabs').getByRole('button', { name: 'People' }).click();
    await page.getByRole('button', { name: /Sample Person/ }).click();
    const remove = page.getByRole('button', { name: 'Remove Floor' });
    await expect(remove.locator('.c-remove-text')).toBeHidden();
    await expect(remove.locator('.c-remove-x')).toBeVisible();
    const box = await remove.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  });
});
