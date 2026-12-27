// Health page when the podman socket is missing (#106). The API is mocked in
// the browser: log-reader answers 503 with its plain-words reason, and the page
// must show that reason, not a bare 502.
import { test, expect, Route, Page } from '@playwright/test';

const SOCKET_ERROR = 'The podman socket is not there (/run/podman/podman.sock). On the host, enable rootless podman\'s socket: systemctl --user enable --now podman.socket';

async function mockApi(page: Page) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/auth/me')) return json({ user: { id: 'a1', email: 'sample@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/system/health')) return json({
      timestamp: '2026-12-27T09:00:00.000Z',
      backend: { uptime_seconds: 60, uptime_human: '1m', memory_mb: 50, memory_total_mb: 100, node_version: 'v22' },
      host: { hostname: 'sample-host', platform: 'linux', arch: 'x64' },
      system: { cpu_pct: 3, cpu_count: 2, mem_used_mb: 500, mem_total_mb: 1000, mem_free_mb: 500, mem_used_pct: 50,
        disk_used_mb: 1000, disk_total_mb: 10000, disk_free_mb: 9000, disk_used_pct: 10 },
      endpoints: [],
      pbx_core: { reachable: true, registrations: 0, calls: 0 },
      database: { size: '10 MB', active_queries: 0, table_sizes: [] },
    });
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    if (path.endsWith('/system/config-warnings')) return json({ warnings: [] });
    if (/\/system\/logs\//.test(path)) return json({ error: SOCKET_ERROR, code: 'log_reader_unavailable' }, 503);
    return json([]);
  });
}

test('health page explains a missing podman socket instead of a bare 502', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'test-token'));
  await mockApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Health' }).click();
  await expect(page.getByText('podman socket is not there')).toBeVisible();
  await expect(page.getByText('systemctl --user enable --now podman.socket')).toBeVisible();
  await expect(page.getByText(/HTTP 502/)).toHaveCount(0);
});
