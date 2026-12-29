// The Conversations page at 360, 390 and desktop widths, with sample data.
// Names and addresses are placeholders (example.net); the API is mocked in the browser.
import { test, expect, Route, Page } from '@playwright/test';
import { readFileSync } from 'fs';

const GROUP = { id: 'g1', name: 'Sample Team', dial_code: '101', mode: 'announce', ptt_default: false, transcribe_enabled: true, chat_enabled: true, holder_count: 0 };
const USER = { id: 'u2', name: 'Ada Example', extension: '2001', email: 'ada@example.net', role: 'member' };
const LINE = { kind: 'said', id: 'l1', at: '2026-12-20T09:15:00.000Z', group: '101', group_name: 'Sample Team', extension: '2001', name: 'Ada Example', text: 'the sample shipment left the depot' };
const SUMMARY = {
  id: 's1', group_name: 'Sample Team', dial_code: '101', shift_start: '2026-12-20T06:00:00.000Z', shift_end: '2026-12-20T14:00:00.000Z',
  label: 'Early shift', summary: 'Sample summary: the shipment left the depot on time.', line_count: 3, partial: false, current: false, created_at: '2026-12-20T14:05:00.000Z',
};

type Opts = { summaries?: unknown[]; enabled?: boolean; lines?: unknown[] };

async function mockApi(page: Page, opts: Opts = {}) {
  const seen: { search: URLSearchParams[] } = { search: [] };
  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/groups')) return json([GROUP]);
    if (path.endsWith('/directory/users') || path.endsWith('/users')) return json([USER]);
    if (path.endsWith('/conversations/summaries')) return json({ enabled: opts.enabled ?? true, summaries: opts.summaries ?? [] });
    if (path.endsWith('/conversations/summaries/s1/source')) return json({ lines: 'Ada Example: the sample shipment left the depot' });
    if (path.endsWith('/conversations/export')) {
      return route.fulfill({ status: 200, headers: { 'Content-Disposition': 'attachment; filename="parley-conversations-sample.csv"' }, contentType: 'text/csv', body: 'When,Group,Who,Kind,Text\n' });
    }
    if (path.endsWith('/conversations')) {
      seen.search.push(url.searchParams);
      const lines = opts.lines ?? [LINE];
      return json({ total: lines.length, lines });
    }
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    return json([]);
  });
  return seen;
}

async function openConversations(page: Page) {
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'test-token'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Conversations', exact: true }).first().click();
  await expect(page.locator('main').getByRole('heading', { level: 1, name: /^Conversations\b/ })).toBeVisible();
}

for (const width of [360, 390, 1280]) {
  test.describe(`Conversations at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test('the page fits and shows the search form', async ({ page }) => {
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      await mockApi(page);
      await openConversations(page);
      await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
      await expect(page.getByText('1 line', { exact: true })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `test-results/${width}-conversations.png`, animations: 'disabled' });
      expect(problems).toEqual([]);
    });

    test('a search sends the words and shows the matching line', async ({ page }) => {
      const seen = await mockApi(page);
      await openConversations(page);
      await page.getByPlaceholder('anything said or typed').fill('shipment');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await expect(page.getByText('the sample shipment left the depot')).toBeVisible();
      await expect(page.getByText('1 line', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
      expect(seen.search.at(-1)?.get('q')).toBe('shipment');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test('no matches says so', async ({ page }) => {
      await mockApi(page, { lines: [] });
      await openConversations(page);
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await expect(page.getByText('Nothing matches.')).toBeVisible();
    });

    test('Export CSV saves a file named by the server', async ({ page }) => {
      await mockApi(page);
      await openConversations(page);
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Export CSV' }).click(),
      ]);
      expect(download.suggestedFilename()).toBe('parley-conversations-sample.csv');
      expect(readFileSync((await download.path())!, 'utf8').split('\n')[0]).toBe('When,Group,Who,Kind,Text');
    });

    test('shift summaries show with their source lines', async ({ page }) => {
      await mockApi(page, { summaries: [SUMMARY] });
      await openConversations(page);
      await expect(page.getByText('Sample summary: the shipment left the depot on time.')).toBeVisible();
      await expect(page.getByText('kept after the lines go')).toBeVisible();
    });

    test('with summaries off, Summarise now is disabled and says why', async ({ page }) => {
      await mockApi(page, { enabled: false });
      await openConversations(page);
      await expect(page.getByText('Shift summaries are off (Settings).')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Summarise now' })).toBeDisabled();
    });

    test('with no summaries yet, the list says so', async ({ page }) => {
      await mockApi(page, { summaries: [] });
      await openConversations(page);
      await expect(page.getByText('No summaries for these dates yet.')).toBeVisible();
    });
  });
}
