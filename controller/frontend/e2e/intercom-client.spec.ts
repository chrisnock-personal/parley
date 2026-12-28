// The intercom client (/intercom-client/): sign in, join a group, push to talk,
// direct call, keyboard shortcuts and the moderator's Mute/Unmute. The
// controller API and the phone system (SIP over WebSocket) are mocked in the
// browser, and the microphone is Chromium's fake device. No audio flows; the
// checks are on what the client sends and whether its mic track is open.
// Sample data only.
import { test, expect, Page, Route } from '@playwright/test';

test.use({
  baseURL: 'http://localhost:5174',
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

const button = {
  directory_user_id: 'u1', target_extension: null, target_group_id: null, target_group_name: null,
  target_group_dial_code: null, target_group_ptt_default: null, target_group_transcribe_enabled: false,
  target_group_chat_enabled: false, target_name: null, label: null, sort_order: 0, favourite: false,
  read_aloud: false, can_talk: true, can_moderate: false, target_group_mode: null,
};
const session = {
  name: 'Sample Operator', extension: '2101',
  buttons: [
    { ...button, id: 'b1', button_type: 'direct', target_extension: '2102', target_name: 'Desk Two' },
    { ...button, id: 'b2', button_type: 'group', target_group_id: 'g1', target_group_name: 'Dispatch',
      target_group_dial_code: '101', target_group_ptt_default: true, target_group_mode: 'talkback',
      can_moderate: true, sort_order: 1 },
  ],
};

// An SDP answer for the offer Chromium sends. ICE never connects, which the
// client doesn't need in order to treat the call as up.
const SDP_ANSWER = [
  'v=0', 'o=- 1 1 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'c=IN IP4 127.0.0.1', 'a=mid:0', 'a=sendrecv', 'a=rtcp-mux',
  'a=ice-ufrag:sample', 'a=ice-pwd:samplesamplesamplesample', `a=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}`,
  'a=setup:active', 'a=rtpmap:111 opus/48000/2', '',
].join('\r\n');

// Stands in for the phone system: accepts the registration and every call.
async function mockPhoneSystem(page: Page) {
  const sent: string[] = []; // "METHOD target" for every request the client makes
  await page.routeWebSocket(/\/ws$/, (ws) => {
    ws.onMessage((raw) => {
      const [head] = String(raw).split('\r\n\r\n');
      const [start, ...headers] = head.split('\r\n');
      if (!start.endsWith('SIP/2.0')) return;
      const [method, uri] = start.split(' ');
      if (method === 'ACK') return;
      sent.push(`${method} ${uri.replace(/^sip:/, '').split('@')[0]}`);
      const keep = headers.filter((h) => /^(Via|From|Call-ID|CSeq):/i.test(h));
      const to = headers.find((h) => /^To:/i.test(h))!;
      const reply = (status: string, extra: string[] = [], body = '') => ws.send([
        `SIP/2.0 ${status}`, ...keep, to.includes(';tag=') ? to : `${to};tag=pbx`, ...extra,
        `Content-Length: ${body.length}`, '', body,
      ].join('\r\n'));
      const contact = headers.find((h) => /^Contact:/i.test(h));
      if (method === 'REGISTER') return reply('200 OK', [`${contact};expires=300`]);
      if (method === 'INVITE') {
        return reply('200 OK', [`Contact: <${uri};transport=ws>`, 'Content-Type: application/sdp'], SDP_ANSWER);
      }
      reply('200 OK');
    });
  });
  return sent;
}

async function signIn(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });

  // Keep hold of the peer connections, to see whether the mic track is open.
  await page.addInitScript(() => {
    const pcs: RTCPeerConnection[] = [];
    (window as unknown as { samplePcs: RTCPeerConnection[] }).samplePcs = pcs;
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config?: RTCConfiguration) { super(config); pcs.push(this); }
    };
  });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ contentType: 'text/css', body: '' }));

  const other = { extension: '2103', name: 'Desk Three', talking: false, muted: false };
  const live = () => ({
    participants: { '101': [{ extension: '2101', name: 'Sample Operator', talking: false }, other] },
    online: ['2101', '2102', '2103'], avatars: {}, recording: { self: false, icm: false, groups: [] },
  });
  const mutes: unknown[] = [];
  await page.route('**/api/v1/intercom-client/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/v1/intercom-client', '');
    const call = `${req.method()} ${path}`;
    const json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    if (call === 'POST /login') return json({ token: 'sample-token', ...session });
    if (call === 'GET /me') return json(session);
    if (call === 'GET /directory') return json([{ extension: '2102', name: 'Desk Two' }, { extension: '2103', name: 'Desk Three' }]);
    if (call === 'GET /groups/participants') return json(live());
    if (call === 'GET /stream') return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(live())}\n\n` });
    if (call === 'POST /call-events') return json({ ok: true });
    if (call === 'POST /groups/101/mute') {
      const body = req.postDataJSON() as { extension: string; muted: boolean };
      mutes.push(body);
      other.muted = body.muted;
      return json({ ok: true, applied: 1 });
    }
    problems.push(`unmocked: ${call}`);
    return route.fulfill({ status: 404, body: '' });
  });

  const sip = await mockPhoneSystem(page);
  await page.goto('/intercom-client/');
  await page.getByLabel('Extension').fill('2101');
  await page.getByLabel('Password').fill('sample-password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect.poll(() => sip).toContain('REGISTER localhost');
  return { sip, mutes, problems };
}

// Is the outgoing mic track of the newest call open?
const micOpen = (page: Page) => page.evaluate(() => {
  const pc = (window as unknown as { samplePcs: RTCPeerConnection[] }).samplePcs.at(-1);
  return pc?.getSenders().find((s) => s.track?.kind === 'audio')?.track?.enabled;
});

test('join a group, push to talk, and leave', async ({ page }) => {
  const { sip, problems } = await signIn(page);
  await page.getByRole('button', { name: /^Join/ }).click();
  const ptt = page.getByRole('button', { name: /^Push To Talk/ });
  await expect(ptt).toBeVisible();
  expect(sip.filter((s) => s.startsWith('INVITE'))).toHaveLength(1);
  expect(sip.find((s) => s.startsWith('INVITE'))).toContain('101');
  await expect.poll(() => micOpen(page)).toBe(false);

  await ptt.hover();
  await page.mouse.down();
  await expect(page.getByRole('button', { name: 'Talking…' })).toBeVisible();
  await expect.poll(() => micOpen(page)).toBe(true);
  await page.mouse.up();
  await expect.poll(() => micOpen(page)).toBe(false);

  await page.getByRole('button', { name: /^Leave/ }).click();
  await expect(page.getByRole('button', { name: /^Join/ })).toBeVisible();
  await expect.poll(() => sip.some((s) => s.startsWith('BYE'))).toBe(true);
  expect(problems).toEqual([]);
});

test('direct call from an intercom key, then hang up', async ({ page }) => {
  const { sip, problems } = await signIn(page);
  await page.getByRole('button', { name: 'Call Desk Two, online' }).click();
  await expect(page.getByText('On call · Desk Two')).toBeVisible();
  expect(sip).toContain('INVITE 2102');
  await expect.poll(() => micOpen(page)).toBe(true); // a direct call starts talking

  await page.getByRole('button', { name: 'Mic on' }).click();
  await expect.poll(() => micOpen(page)).toBe(false);
  await page.getByRole('button', { name: 'Hang up', exact: true }).click();
  await expect(page.getByText('No call')).toBeVisible();
  await expect.poll(() => sip.some((s) => s.startsWith('BYE'))).toBe(true);
  expect(problems).toEqual([]);
});

test('keyboard shortcuts: group keys, intercom key and hang up', async ({ page }) => {
  const { sip, problems } = await signIn(page);
  await expect(page.getByRole('button', { name: /^Join/ })).toBeEnabled();

  await page.keyboard.press('Digit1'); // tap to join
  await expect(page.getByRole('button', { name: /^Push To Talk/ })).toBeVisible();
  await expect.poll(() => micOpen(page)).toBe(false);
  await page.keyboard.down('Digit1'); // hold to talk
  await expect.poll(() => micOpen(page)).toBe(true);
  await page.keyboard.up('Digit1');
  await expect.poll(() => micOpen(page)).toBe(false);
  await page.keyboard.down('Space'); // talk in every joined group
  await expect.poll(() => micOpen(page)).toBe(true);
  await page.keyboard.up('Space');
  await expect.poll(() => micOpen(page)).toBe(false);
  await page.keyboard.press('Shift+Digit1'); // leave
  await expect(page.getByRole('button', { name: /^Join/ })).toBeVisible();

  await page.keyboard.press('F1');
  await expect(page.getByText('On call · Desk Two')).toBeVisible();
  expect(sip).toContain('INVITE 2102');
  await page.keyboard.press('Enter');
  await expect(page.getByText('No call')).toBeVisible();
  expect(problems).toEqual([]);
});

test('a moderator mutes and unmutes someone from the Participants list', async ({ page }) => {
  const { mutes, problems } = await signIn(page);
  await page.getByRole('button', { name: /^Join/ }).click();
  await page.getByRole('button', { name: /Participants · 2/ }).click();
  await page.getByTitle('Mute Desk Three', { exact: true }).click();
  await expect(page.getByTitle('Unmute Desk Three')).toBeVisible();
  await page.getByTitle('Unmute Desk Three').click();
  await expect(page.getByTitle('Mute Desk Three', { exact: true })).toBeVisible();
  expect(mutes).toEqual([{ extension: '2103', muted: true }, { extension: '2103', muted: false }]);
  expect(problems).toEqual([]);
});
