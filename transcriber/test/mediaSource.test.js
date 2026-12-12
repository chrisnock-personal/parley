// Regression checks for issue #67: the transcriber tap bound a UDP port on
// the LAN address and decoded every packet that reached it, whatever its
// sender. The tap must accept media only from the source rtpengine
// negotiated in the subscribe SDP. Run with `npm test` (builds TypeScript first).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { negotiatedSource, isFromSource } = require('../dist/mediaSource');

const sdp = (lines) => lines.join('\r\n') + '\r\n';

test('reads the address and port rtpengine sends media from', () => {
  const offer = sdp([
    'v=0', 'o=- 1 1 IN IP4 192.168.1.10', 's=-', 'c=IN IP4 192.168.1.10', 't=0 0',
    'm=audio 30024 RTP/AVP 9 101', 'a=rtpmap:9 G722/8000',
  ]);
  assert.deepEqual(negotiatedSource(offer), { address: '192.168.1.10', port: 30024 });
});

test('a media-level c= line overrides the session-level one', () => {
  const offer = sdp([
    'v=0', 'o=- 1 1 IN IP4 10.0.0.1', 's=-', 'c=IN IP4 10.0.0.1', 't=0 0',
    'm=audio 31000 RTP/AVP 0', 'c=IN IP4 192.168.1.20', 'a=rtpmap:0 PCMU/8000',
  ]);
  assert.deepEqual(negotiatedSource(offer), { address: '192.168.1.20', port: 31000 });
});

test('a session-level c= applies when the audio section has none', () => {
  const offer = sdp([
    'v=0', 'o=- 1 1 IN IP4 192.168.1.30', 's=-', 'c=IN IP4 192.168.1.30/127', 't=0 0',
    'm=audio 32000 RTP/AVP 8', 'a=rtpmap:8 PCMA/8000',
  ]);
  assert.deepEqual(negotiatedSource(offer), { address: '192.168.1.30', port: 32000 });
});

test('no source when the SDP has no audio section, port or address', () => {
  assert.equal(negotiatedSource(sdp(['v=0', 'c=IN IP4 192.168.1.1', 'm=video 9000 RTP/AVP 96'])), null);
  assert.equal(negotiatedSource(sdp(['v=0', 'c=IN IP4 192.168.1.1', 'm=audio 0 RTP/AVP 0'])), null);
  assert.equal(negotiatedSource(sdp(['v=0', 'm=audio 9000 RTP/AVP 0'])), null);
});

test('packets from the negotiated address and port are accepted', () => {
  const expected = { address: '192.168.1.10', port: 30024 };
  assert.equal(isFromSource(expected, { address: '192.168.1.10', port: 30024 }), true);
});

test('packets from another host on the LAN are rejected', () => {
  const expected = { address: '192.168.1.10', port: 30024 };
  assert.equal(isFromSource(expected, { address: '192.168.1.99', port: 30024 }), false);
});

test('packets from the right host but another port are rejected', () => {
  const expected = { address: '192.168.1.10', port: 30024 };
  assert.equal(isFromSource(expected, { address: '192.168.1.10', port: 40000 }), false);
});

test('tap checks the sender before it decodes anything', () => {
  // The source gate has to run before rtpPayload and the decoders, or a
  // foreign packet is still parsed. Checked on the source text, as the
  // backend's route tests do, since the tap needs rtpengine to run.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'tap.ts'), 'utf8');
  const onRtp = src.slice(src.indexOf('private onRtp('));
  const gate = onRtp.indexOf('isFromSource(');
  const decode = onRtp.indexOf('rtpPayload(');
  assert.ok(gate > 0, 'onRtp must call isFromSource');
  assert.ok(gate < decode, 'the sender check must come before rtpPayload');
  assert.match(src, /sock\.on\('message', \(msg, from\)/, 'the message handler must receive the sender');
});
