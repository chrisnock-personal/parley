// Regression checks for issue #16: a line with two sentences must not be
// reduced to its first sentence on the way from whisper's response to the
// transcript line. Run with `npm test` (builds TypeScript first).
process.env.INTERNAL_API_TOKEN = 'test-token-012345678901234567890123456789';
process.env.PGPASSWORD = 'test-password-0123456789';
delete process.env.TRANSCRIPT_DEBUG_DIR;
delete process.env.TRANSCRIPT_PROMPT;

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { config } = require('../dist/config');
const { SAMPLE_RATE } = require('../dist/audio');
const { transcribe, whisperVerdict } = require('../dist/whisper');

const FULL = 'The wide shot of the desk is framed. Give me a moment on focus.';
const TWO_SEGMENTS = {
  text: FULL,
  segments: [
    { text: 'The wide shot of the desk is framed.', no_speech_prob: 0.02, avg_logprob: -0.04 },
    { text: 'Give me a moment on focus.', no_speech_prob: 0.03, avg_logprob: -0.05 },
  ],
};

function speech(seconds = 1) {
  const pcm = new Int16Array(seconds * SAMPLE_RATE);
  pcm.fill(10000);
  return pcm;
}

async function withWhisper(body, run, onRequest = () => {}) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    onRequest(req, Buffer.concat(chunks).toString('utf8'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const oldUrl = config.whisperUrl;
  config.whisperUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run();
  } finally {
    config.whisperUrl = oldUrl;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('verbose_json with two sentences stores both, not just the first', async () => {
  let form = '';
  await withWhisper(TWO_SEGMENTS, async () => {
    const text = await transcribe(speech(), { extension: '9001', group: '*8900' });
    assert.equal(text, FULL);
  }, (req, body) => {
    assert.equal(req.url, '/inference');
    assert.equal(req.method, 'POST');
    form = body;
  });
  assert.match(form, /name="response_format"\r\n\r\nverbose_json/);
  assert.match(form, /name="audio_ctx"/);
});

test('a text-only response with two sentences stores both', async () => {
  await withWhisper({ text: FULL }, async () => {
    assert.equal(await transcribe(speech(), { extension: '9001', group: '*8900' }), FULL);
  });
});

test('a segment dropped by a gate is identifiable, not silently lost', () => {
  const verdict = whisperVerdict({
    text: FULL,
    segments: [TWO_SEGMENTS.segments[0], { ...TWO_SEGMENTS.segments[1], no_speech_prob: 0.7 }],
  }, '');
  assert.equal(verdict.text, 'The wide shot of the desk is framed.');
  assert.deepEqual(verdict.decisions.map((d) => ({ index: d.index, kept: d.kept, reason: d.reason })), [
    { index: 0, kept: true, reason: null },
    { index: 1, kept: false, reason: 'no_speech_prob' },
  ]);
  // A response whose text disagrees with its segments is reported, never
  // repaired from response.text: that would invent words whisper didn't
  // put in a segment (issue #16).
  assert.equal(whisperVerdict({ text: FULL, segments: [TWO_SEGMENTS.segments[0]] }, '').text,
    'The wide shot of the desk is framed.');
});
