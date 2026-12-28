// The intercom client against the real phone system: two demo users in two
// browsers, each with Chromium's fake microphone (a repeating beep). The checks
// are on the audio that actually arrives at the other end.
import { test, expect, Browser, Page, APIRequestContext } from '@playwright/test';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

// Audio energy received in one window: a beep per second gives far more than
// SOUND, a muted sender far less than SILENCE.
const WINDOW_MS = 4000;
const SOUND = 0.005;
const SILENCE = 0.0005;

// The newest open call's received audio energy, or -1 without one.
const receivedEnergy = (page: Page) => page.evaluate(async () => {
  const pc = (window as unknown as { samplePcs: RTCPeerConnection[] }).samplePcs
    .filter((p) => p.connectionState !== 'closed').at(-1);
  if (!pc) return -1;
  let energy = -1;
  (await pc.getStats()).forEach((r) => {
    if (r.type === 'inbound-rtp' && r.kind === 'audio') energy = r.totalAudioEnergy ?? 0;
  });
  return energy;
});

async function heard(page: Page, who: string) {
  const before = await receivedEnergy(page);
  await page.waitForTimeout(WINDOW_MS);
  const after = await receivedEnergy(page);
  // No inbound audio at all must not pass as silence.
  const got = before < 0 || after < 0 ? Number.NaN : after - before;
  console.log(`${who} received energy ${got}`);
  return got;
}
const hears = (page: Page, who: string) =>
  expect.poll(() => heard(page, who), { timeout: 30_000, message: `${who} hears audio` }).toBeGreaterThan(SOUND);
const hearsNothing = (page: Page, who: string) =>
  expect.poll(() => heard(page, who), { timeout: 30_000, message: `${who} hears nothing` }).toBeLessThan(SILENCE);

const crashes: string[] = [];

async function signIn(browser: Browser, extension: string, name: string) {
  const context = await browser.newContext({ permissions: ['microphone'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => crashes.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`${name} console: ${m.text()}`); });
  await page.addInitScript(() => {
    const pcs: RTCPeerConnection[] = [];
    (window as unknown as { samplePcs: RTCPeerConnection[] }).samplePcs = pcs;
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config?: RTCConfiguration) { super(config); pcs.push(this); }
    };
  });
  // First line of every SIP message, so a failed call can be followed in the CI log.
  page.on('websocket', (ws) => {
    if (!ws.url().endsWith('/ws')) return;
    const line = (arrow: string) => (f: { payload: string | Buffer }) =>
      console.log(`${new Date().toISOString().slice(11, 23)} ${name} ${arrow} ${String(f.payload).split('\r\n')[0]}`);
    ws.on('framesent', line('sends'));
    ws.on('framereceived', line('gets'));
  });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.goto('/intercom-client/');
  await page.getByLabel('Extension').fill(extension);
  await page.getByLabel('Password').fill(env('DEMO_PASSWORD'));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Groups' })).toBeVisible();
  return page;
}

// Signs the admin in (changing the first password, as the server insists) and
// makes the Director a moderator of the Cameras group.
async function makeDirectorModerator(request: APIRequestContext) {
  const headers: Record<string, string> = { 'X-Parley-Request': '1' };
  const login = (password: string) => request.post('/api/v1/auth/login', {
    headers, data: { email: 'admin@intercom.local', password },
  });
  const chosen = env('E2E_NEW_ADMIN_PASSWORD');
  let res = await login(env('ADMIN_PASSWORD'));
  const firstSignIn = res.ok();
  if (!firstSignIn) res = await login(chosen); // a restarted worker: already changed
  expect(res.status(), 'admin sign-in').toBe(200);
  headers.Authorization = `Bearer ${(await res.json()).token}`;
  if (firstSignIn) {
    const changed = await request.post('/api/v1/auth/change-password', {
      headers, data: { currentPassword: env('ADMIN_PASSWORD'), newPassword: chosen },
    });
    expect(changed.status(), 'password change').toBe(200);
  }
  const groups: { id: string; dial_code: string }[] = await (await request.get('/api/v1/groups', { headers })).json();
  const cameras = groups.find((g) => g.dial_code === 'cameras')!;
  const holders: { button_id: string; extension: string }[] =
    await (await request.get(`/api/v1/groups/${cameras.id}/holders`, { headers })).json();
  const director = holders.find((h) => h.extension === '2001')!;
  const patched = await request.patch(`/api/v1/groups/${cameras.id}/holders/${director.button_id}`, {
    headers, data: { can_moderate: true },
  });
  expect(patched.status(), 'make moderator').toBe(200);
}

let director: Page;
let camera: Page;

test.beforeAll(async ({ playwright, baseURL }) => {
  const request = await playwright.request.newContext({ baseURL });
  await makeDirectorModerator(request);
  await request.dispose();
});

test.beforeEach(async ({ browser }) => {
  crashes.length = 0;
  director = await signIn(browser, '2001', 'Director');
  camera = await signIn(browser, '2005', 'Camera 1');
});

test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) {
    for (const [name, page] of [['Director', director], ['Camera 1', camera]] as const) {
      const state = await page.evaluate(() => ({
        text: document.body.innerText,
        calls: (window as unknown as { samplePcs: RTCPeerConnection[] }).samplePcs.map((p) =>
          `${p.signalingState} gathering=${p.iceGatheringState} connection=${p.connectionState}`),
      }));
      console.log(`--- ${name} at failure ---\n${state.calls.join('\n')}\n${state.text}`);
    }
  }
  await director?.context().close();
  await camera?.context().close();
  expect(crashes).toEqual([]);
});

// The phone system asks the called client to pick up by itself. A client built
// today shows the incoming-call banner instead: the image installs a newer
// jssip than the lockfile, where `session._request` no longer exists. Remove
// `test.fail` once that is fixed.
test('direct call is answered automatically', async () => {
  test.fail();
  await camera.getByRole('button', { name: 'Call Director, online' }).click();
  await expect(director.getByText(/^On call ·/)).toBeVisible({ timeout: 10_000 });
});

test('direct call: audio both ways, mic off and on, hang up', async () => {
  await camera.getByRole('button', { name: 'Call Director, online' }).click();
  // Answered by hand when the banner shows (see the test above).
  const answer = director.getByRole('button', { name: 'Answer on Intercom' });
  const onCall = director.getByText(/^On call ·/);
  await expect(answer.or(onCall)).toBeVisible({ timeout: 30_000 });
  if (await answer.isVisible()) await answer.click();
  await expect(onCall).toBeVisible({ timeout: 30_000 });
  await expect(camera.getByText(/^On call ·/)).toBeVisible();

  await hears(director, 'Director');
  await hears(camera, 'Camera 1');

  await camera.getByRole('button', { name: 'Mic on' }).click();
  await hearsNothing(director, 'Director');
  await camera.getByRole('button', { name: 'Mic off' }).click();
  await hears(director, 'Director');

  await camera.getByRole('button', { name: 'Hang up', exact: true }).click();
  await expect(camera.getByText('No call')).toBeVisible();
  await expect(director.getByText('No call')).toBeVisible();
});

test('group: push to talk, then the moderator mutes and unmutes', async () => {
  for (const page of [director, camera]) {
    await page.locator('.group-tile').filter({ hasText: 'Cameras' }).getByRole('button', { name: /^Join/ }).click();
  }
  const card = (page: Page) => page.locator('.group-card').filter({ hasText: 'Cameras' });
  const ptt = card(camera).getByRole('button', { name: /^Push To Talk/ });
  await expect(ptt).toBeVisible({ timeout: 30_000 });
  await expect(card(director).getByRole('button', { name: /^Push To Talk/ })).toBeVisible({ timeout: 30_000 });
  await card(director).getByRole('button', { name: /Participants · 2/ }).click();

  // Joined muted; audio only while the button is held.
  await hearsNothing(director, 'Director');
  await ptt.hover();
  await camera.mouse.down();
  await hears(director, 'Director');
  await camera.mouse.up();
  await hearsNothing(director, 'Director');

  // Mic latched open, then muted by the moderator: the server stops the audio.
  await card(camera).getByRole('button', { name: 'Mic muted' }).click();
  await hears(director, 'Director');
  await card(director).getByTitle('Mute Camera 1', { exact: true }).click();
  await expect(card(camera).getByRole('status')).toContainText(/Muted by .*Director/);
  await hearsNothing(director, 'Director');

  await card(director).getByTitle('Unmute Camera 1').click();
  await expect(card(camera).getByRole('status')).toHaveCount(0);
  await hears(director, 'Director');

  await card(camera).getByRole('button', { name: /^Leave/ }).click();
  await expect(card(director).getByRole('button', { name: /Participants · 1/ })).toBeVisible();
});
