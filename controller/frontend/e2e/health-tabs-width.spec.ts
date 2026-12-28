// The Health page's container-log service tabs (seven names) at phone widths. The
// strip scrolls sideways inside its panel, so the page does not get wider, and every
// tab can still be reached and opened. Sample data; the API is mocked in the browser.
import { test, expect, Route, Page } from '@playwright/test';

const SERVICES = ['pbx-core', 'controller-backend', 'controller-frontend', 'rtpengine', 'freeswitch', 'transcriber', 'postgres'];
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

async function mockApi(page: Page) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/system/health')) return json(HEALTH);
    if (path.endsWith('/system/config-warnings')) return json({ warnings: [] });
    if (path.includes('/system/logs/')) return json({ lines: ['sample line'], errors: [], service: 'parley' });
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    return json([]);
  });
}

for (const width of [360, 390]) {
  test.describe(`Health log tabs at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test('the tab strip scrolls inside the page, every service opens, and the page does not widen', async ({ page }, info) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(() => localStorage.setItem('intercom_token', 'test-token'));
      await mockApi(page);
      await page.goto('/');
      const tabs = page.locator('nav.c-tabs');
      await tabs.getByRole('button', { name: 'More', exact: true }).click();
      await page.locator('#c-more-sheet').getByRole('button', { name: 'Health', exact: true }).click();
      await expect(page.locator('main').getByRole('heading', { level: 2, name: 'Container Logs' })).toBeVisible();

      const strip = page.locator('.nav-tabs.scroll');
      await expect(strip).toHaveCount(1);
      const shape = await strip.evaluate((el) => ({ overflowX: getComputedStyle(el).overflowX, wider: el.scrollWidth > el.clientWidth }));
      expect(shape.overflowX).toBe('auto');
      expect(shape.wider, 'the seven tabs are wider than a phone, so the strip must scroll').toBe(true);

      const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(pageOverflow, 'the page must not get wider than the screen').toBeLessThanOrEqual(0);

      await info.attach?.('health-tabs', { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' }).catch(() => {});
      await page.screenshot({ path: `test-results/health-tabs-${width}.png` });

      for (const name of SERVICES) {
        const tab = strip.getByRole('button', { name, exact: true });
        await tab.scrollIntoViewIfNeeded();
        await tab.click();
        await expect(tab, `${name} opens`).toHaveClass(/active/);
      }
      expect(errors).toEqual([]);
    });
  });
}
