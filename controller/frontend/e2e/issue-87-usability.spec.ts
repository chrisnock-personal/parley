// Parley #87: confirm dialog, Danger row, Remove button and health log default,
// at 360 px, 390 px and desktop. Sample names and 192.0.2.x addresses only;
// the API is mocked in the browser.
import { test, expect, Route, Page } from '@playwright/test';

const USERS = [
  { id: 'u1', name: 'Sample Person', extension: '2101', enabled: true, siprec_enabled: false, group_count: 1, key_count: 1 },
];
const GROUPS = [
  { id: 'g1', name: 'Floor', description: null, mode: 'talkback', ptt_default: true, dial_code: '101', transcribe_enabled: true, chat_enabled: false, holder_count: 0 },
];
const BUTTONS = [
  { id: 'b1', directory_user_id: 'u1', button_type: 'group', target_extension: null, target_group_id: 'g1', target_group_name: 'Floor', target_group_dial_code: '101', label: null, sort_order: 0 },
];

type Calls = { deletedPeople: number; deletedGroups: number };

async function mockApi(page: Page, calls: Calls) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'a1', email: 'sample@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/directory-users') && req.method() === 'GET') return json(USERS);
    if (/\/directory-users\/u1$/.test(path) && req.method() === 'DELETE') { calls.deletedPeople += 1; return json({ ok: true }); }
    if (path.endsWith('/directory-users/u1/buttons')) return json(BUTTONS);
    if (/\/groups\/g1$/.test(path) && req.method() === 'DELETE') { calls.deletedGroups += 1; return json({ ok: true }); }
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
    if (/\/system\/logs\//.test(path))
      return json({ service: 'controller', lines: ['INFO started', 'ERROR sample failure'], errors: ['ERROR sample failure'] });
    return json([]);
  });
}

async function signedIn(page: Page) {
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'test-token'));
}

// Wide screens use the sidebar; phones use the bottom bar, with Health under More.
async function openPage(page: Page, width: number, label: string) {
  if (width > 720) {
    await page.getByRole('button', { name: label, exact: true }).click();
  } else {
    await page.locator('nav.c-tabs').getByRole('button', { name: label, exact: true }).click();
  }
}

async function openHealth(page: Page, width: number) {
  if (width > 720) {
    await page.getByRole('button', { name: 'Health' }).click();
  } else {
    await page.locator('nav.c-tabs').getByRole('button', { name: 'More' }).click();
    await page.locator('#c-more-sheet').getByRole('button', { name: 'Health' }).click();
  }
}

for (const width of [360, 390, 1100]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test('person delete: Escape and Cancel do nothing; confirm deletes once, no browser dialog', async ({ page }) => {
      const calls: Calls = { deletedPeople: 0, deletedGroups: 0 };
      let nativeDialogs = 0;
      page.on('dialog', (d) => { nativeDialogs += 1; void d.dismiss(); });
      await signedIn(page);
      await mockApi(page, calls);
      await page.goto('/');
      await openPage(page, width, 'People');
      await page.getByRole('button', { name: /Sample Person/ }).click();

      const dlg = page.locator('dialog.c-confirm');
      await page.getByRole('button', { name: 'Delete person' }).click();
      await expect(dlg.getByRole('heading')).toHaveText('Delete Sample Person?');
      await page.keyboard.press('Escape');
      await expect(dlg).toHaveCount(0);

      await page.getByRole('button', { name: 'Delete person' }).click();
      await dlg.getByRole('button', { name: 'Cancel' }).click();
      await expect(dlg).toHaveCount(0);
      expect(calls.deletedPeople).toBe(0);

      await page.getByRole('button', { name: 'Delete person' }).click();
      await dlg.getByRole('button', { name: 'Delete Sample Person' }).click();
      await expect.poll(() => calls.deletedPeople).toBe(1);
      expect(nativeDialogs).toBe(0);
    });

    test('group delete names the group; Escape keeps it; confirm deletes once', async ({ page }) => {
      const calls: Calls = { deletedPeople: 0, deletedGroups: 0 };
      await signedIn(page);
      await mockApi(page, calls);
      await page.goto('/');
      await openPage(page, width, 'Groups');
      await page.getByRole('button', { name: /Floor/ }).first().click();

      const dlg = page.locator('dialog.c-confirm');
      await page.getByRole('button', { name: 'Delete group' }).click();
      await expect(dlg.getByRole('heading')).toHaveText('Delete Floor?');
      await page.keyboard.press('Escape');
      await expect(dlg).toHaveCount(0);
      expect(calls.deletedGroups).toBe(0);

      await page.getByRole('button', { name: 'Delete group' }).click();
      await dlg.getByRole('button', { name: 'Delete Floor' }).click();
      await expect.poll(() => calls.deletedGroups).toBe(1);
    });

    test('Delete person sits in its own Danger row on the person card', async ({ page }) => {
      await signedIn(page);
      await mockApi(page, { deletedPeople: 0, deletedGroups: 0 });
      await page.goto('/');
      await openPage(page, width, 'People');
      await page.getByRole('button', { name: /Sample Person/ }).click();
      const row = page.locator('.c-danger-row');
      await expect(row).toBeVisible();
      await expect(row.getByRole('button', { name: 'Delete person' })).toBeVisible();
      await expect(row.getByText('Reset password')).toHaveCount(0);
      await expect(row.getByText('Remove')).toHaveCount(0);
    });

    test('Remove: text on wide screens, × with a 44 px hit area on phones', async ({ page }) => {
      await signedIn(page);
      await mockApi(page, { deletedPeople: 0, deletedGroups: 0 });
      await page.goto('/');
      await openPage(page, width, 'People');
      await page.getByRole('button', { name: /Sample Person/ }).click();
      const remove = page.getByRole('button', { name: 'Remove Floor' });
      await expect(remove).toBeVisible();
      if (width > 720) {
        await expect(remove.locator('.c-remove-text')).toBeVisible();
      } else {
        await expect(remove.locator('.c-remove-text')).toBeHidden();
        await expect(remove.locator('.c-remove-x')).toBeVisible();
        const box = await remove.boundingBox();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }
    });

    test('health logs open on errors and warnings; All lines is one click away', async ({ page }) => {
      await signedIn(page);
      await mockApi(page, { deletedPeople: 0, deletedGroups: 0 });
      await page.goto('/');
      await openHealth(page, width);
      await expect(page.getByRole('button', { name: 'Errors and warnings only' })).toHaveClass(/primary/);
      await expect(page.locator('.log-viewer')).toHaveText('ERROR sample failure');
      await page.getByRole('button', { name: 'All lines' }).click();
      await expect(page.locator('.log-viewer')).toContainText('INFO started');
    });
  });
}
