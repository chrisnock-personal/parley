// GH #145: OLLAMA_URL and OLLAMA_MODEL are editable in Settings with validation.
import { test, expect, Route } from '@playwright/test';

const baseSettings = {
  siprec_srs_uri: null,
  transcript_retention_days: 30,
  archive_enabled: false,
  archive_transfer: { type: 'local', path: 'transcripts' },
  summaries_enabled: false,
  ollama_url: 'http://host.containers.internal:11434',
  ollama_model: 'qwen2.5:7b',
  shift_starts: ['06:00', '14:00'],
  shift_timezone: 'UTC',
  shift_names: {},
  backup_recipient: null,
  archive_last_error: null,
};

async function openSettings(page: import('@playwright/test').Page, width: number) {
  const saves: Record<string, unknown>[] = [];
  let current = { ...baseSettings };
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    if (path.endsWith('/settings') && route.request().method() !== 'GET') {
      const patch = route.request().postDataJSON() as Record<string, unknown>;
      saves.push(patch);
      current = { ...current, ...patch };
      return json(current);
    }
    if (path.endsWith('/auth/me')) return json({ user: { id: 'u1', email: 'admin@example.net', role: 'admin', password_changed: true } });
    if (path.endsWith('/settings')) return json(current);
    if (path.endsWith('/settings/tls')) return json({ uploaded: null, serving: null });
    if (path.endsWith('/live')) return json({ registrations: [], calls: [], talking: [] });
    if (path.endsWith('/live/stream')) return route.fulfill({ status: 404, body: '' });
    return json([]);
  });
  await page.addInitScript(() => localStorage.setItem('intercom_token', 'sample-token'));
  await page.goto('/');
  if (width > 720) {
    await page.getByRole('navigation', { name: 'Console' }).getByRole('button', { name: 'Settings' }).click();
  } else {
    await page.locator('nav.c-tabs').getByRole('button', { name: 'More', exact: true }).click();
    await page.locator('#c-more-sheet').getByRole('button', { name: 'Settings', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  return saves;
}

for (const [label, width] of [['360 px', 360], ['390 px', 390], ['desktop', 1280]] as const) {
  test.describe(label, () => {
    test.use({ viewport: { width, height: 900 } });

    test('validates and saves Ollama address and summary model', async ({ page }) => {
      const saves = await openSettings(page, width);
      const urlInput = page.getByLabel('Ollama address');
      const modelInput = page.getByLabel('Summary model');
      await expect(urlInput).toHaveValue('http://host.containers.internal:11434');
      await expect(modelInput).toHaveValue('qwen2.5:7b');

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);

      await urlInput.fill('not-a-url');
      await page.getByRole('button', { name: 'Save settings' }).click();
      await expect(page.locator('.error-banner')).toContainText('Ollama address must be an http:// or https:// address');
      expect(saves).toEqual([]);

      await urlInput.fill('https://ollama.example.net:11434/');
      await modelInput.fill('bad model!');
      await page.getByRole('button', { name: 'Save settings' }).click();
      await expect(page.locator('.error-banner')).toContainText('Summary model must be a model name');
      expect(saves).toEqual([]);

      await modelInput.fill('llama3.2:3b');
      await page.getByRole('button', { name: 'Save settings' }).click();
      await expect(page.getByText('Settings saved.')).toBeVisible();
      expect(saves.at(-1)).toMatchObject({
        ollama_url: 'https://ollama.example.net:11434',
        ollama_model: 'llama3.2:3b',
      });
    });
  });
}
