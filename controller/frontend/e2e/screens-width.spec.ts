// Groups, People, Settings, Health and Audit at 360, 390 and desktop widths, with
// sample data. Names are placeholders (example.net); the API is mocked in the browser.
// Each page must show its content, have no sideways scroll, and raise no page errors.
import { test, expect, Route, Page } from '@playwright/test';

const GROUP = { id: 'g1', name: 'Sample Team', dial_code: '101', mode: 'announce', ptt_default: false, transcribe_enabled: true, chat_enabled: true, holder_count: 0 };
const HEALTH = {
  timestamp: '2026-01-01T00:00:00Z',
  backend: { uptime_seconds: 3600, uptime_human: '1h 0m', memory_mb: 120, memory_total_mb: 512, node_version: 'v22' },
  host: { hostname: 'example-host', platform: 'linux', arch: 'x64' },
  system: { cpu_pct: 12, cpu_count: 4, mem_used_mb: 900, mem_total_mb: 4096, mem_free_mb: 3196, mem_used_pct: 22,
    disk_used_mb: 10240, disk_total_mb: 51200, disk_free_mb: 40960, disk_used_pct: 20 },
  endpoints: [],
  pbx_core: { reachable: true, registrations: 0, calls: 0 },
  database: { size: '12 MB', active_queries: 0, table_sizes: [] },
};
const USER = { id: 'u2', name: 'Ada Example', extension: '2001', email: 'ada@example.net', role: 'member' };

async function mockApi(page: Page) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/groups')) return json([GROUP]);
    if (path.endsWith('/directory/users') || path.endsWith('/users')) return json([USER]);
    if (path.endsWith('/system/health')) return json(HEALTH);
    if (path.endsWith('/system/config-warnings')) return json({ warnings: [] });
    if (path.endsWith('/system/audit')) return json({ rows: [], total: 0, limit: 50, offset: 0 });
    if (path.includes('/system/logs/')) return json({ lines: [], errors: [], service: 'parley' });
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    return json([]);
  });
}

// On phones, Settings, Health and Audit sit behind the More sheet.
const SYSTEM_PAGES = new Set(['Settings', 'Health', 'Audit']);

async function openPage(page: Page, label: string, width: number) {
  if (width > 720) {
    await page.getByRole('button', { name: label, exact: true }).click();
    return;
  }
  const tabs = page.locator('nav.c-tabs');
  if (SYSTEM_PAGES.has(label)) {
    await tabs.getByRole('button', { name: 'More', exact: true }).click();
    await page.locator('#c-more-sheet').getByRole('button', { name: label, exact: true }).click();
  } else {
    await tabs.getByRole('button', { name: label, exact: true }).click();
  }
}

const PAGES: { label: string; heading?: RegExp }[] = [
  { label: 'Groups', heading: /^Groups\b/ },
  { label: 'People', heading: /^People\b/ },
  { label: 'Settings' },
  { label: 'Health' },
  { label: 'Audit', heading: /^Audit\b/ },
];

for (const width of [360, 390, 1280]) {
  test.describe(`Screens at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test('each page fits the screen and shows its content', async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(() => localStorage.setItem('intercom_token', 'test-token'));
      await mockApi(page);
      await page.goto('/');
      for (const { label, heading } of PAGES) {
        await openPage(page, label, width);
        const shown = await page.locator('main').waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false);
        const body = shown ? '' : (await page.innerText('body').catch(() => '')).slice(0, 200);
        expect(shown, `${label} at ${width}px: no main. page errors=${JSON.stringify(errors)} body=${JSON.stringify(body)}`).toBe(true);
        if (heading) {
          await expect(page.locator('main').getByRole('heading', { level: 1, name: heading })).toBeVisible();
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        const wide = overflow > 0 ? await page.evaluate(() => Array.from(document.querySelectorAll('body *'))
          .map((el) => ({ el, r: el.getBoundingClientRect().right }))
          .filter((x) => x.r > window.innerWidth + 1)
          .sort((a, b) => b.r - a.r).slice(0, 3)
          .map((x) => {
            const chain = []; let n: Element | null = x.el;
            for (let i = 0; i < 4 && n; i++, n = n.parentElement) {
              const b = n.getBoundingClientRect();
              chain.push(`${n.tagName.toLowerCase()}.${String(n.className).slice(0, 30)}[${Math.round(b.left)}-${Math.round(b.right)}]`);
            }
            return `${x.el.tagName.toLowerCase()} right=${Math.round(x.r)} via ${chain.join(' < ')}`;
          })) : [];
        expect(overflow, `${label} at ${width}px; widest: ${wide.join(' | ')}`).toBeLessThanOrEqual(0);
      }
      expect(errors).toEqual([]);
    });
  });
}
