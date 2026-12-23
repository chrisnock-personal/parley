// The Audit page's "Export CSV" download, with sample data.
// Names and addresses are placeholders (example.net); the API is mocked in the browser.
import { test, expect, Route } from '@playwright/test';
import { readFileSync } from 'fs';

const ENTRIES = [
  {
    id: 'a1', event_time: '2026-12-20T09:15:00.000Z', actor: 'ada@example.net', actor_name: '=HYPERLINK("https://example.net","Ada")',
    action: 'update', entity_type: 'person', entity_name: 'Test, "Quoted" person', metadata: { fields: ['name'] },
  },
  {
    id: 'a2', event_time: '2026-12-20T10:02:00.000Z', actor: 'admin@example.net', actor_name: '+Admin Example',
    action: 'login', entity_type: 'session', entity_name: null, metadata: {},
  },
];

async function mockApi(page: import('@playwright/test').Page) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/system/audit')) return json({ rows: ENTRIES, total: ENTRIES.length, limit: 500, offset: 0 });
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' }); // page falls back to polling
    if (path.endsWith('/live/mute-all')) return json([]);
    return json([]);
  });
}

test('the audit CSV keeps formula-looking and quoted cells as safe text', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'test-token'));
  await mockApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Audit' }).click();
  await expect(page.getByRole('heading', { name: 'Audit' })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^parley-audit-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = readFileSync(await download.path(), 'utf8');
  const lines = text.split('\n');

  expect(lines[0]).toBe('When,Who,What,Details');
  // Formula-looking name: apostrophe added, then quoted (it contains quotes and a comma-free value).
  expect(lines[1].startsWith(
    '2026-12-20T09:15:00.000Z,"\'=HYPERLINK(""https://example.net"",""Ada"") (ada@example.net)",changed,'
  )).toBe(true);
  // "+" name: apostrophe added; no quoting needed.
  expect(lines[2].startsWith(
    "2026-12-20T10:02:00.000Z,'+Admin Example (admin@example.net),signed in,"
  )).toBe(true);
  // Commas and quotes in a subject are quoted and doubled.
  expect(lines[1]).toContain('"Test, ""Quoted"" person');
});
