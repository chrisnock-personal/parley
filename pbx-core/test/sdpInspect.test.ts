import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hasSecureMedia, hasSdesSrtp, isTlsTransport, sdpMode,
} from '../src/sdpInspect';

const plainSdp = [
  'v=0',
  'o=- 1 1 IN IP4 192.168.1.10',
  's=-',
  'c=IN IP4 192.168.1.10',
  't=0 0',
  'm=audio 40000 RTP/AVP 0 8',
  'a=rtpmap:0 PCMU/8000',
  '',
].join('\r\n');

const sdesSdp = [
  'v=0',
  'o=- 1 1 IN IP4 192.168.1.10',
  's=-',
  'c=IN IP4 192.168.1.10',
  't=0 0',
  'm=audio 40000 RTP/SAVP 0 8',
  'a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:PS1uQCVeeCFCanVmcjkpPywjNWhcYD0mXXtxaVBR',
  'a=rtpmap:0 PCMU/8000',
  '',
].join('\r\n');

const webrtcSdp = [
  'v=0',
  'o=- 1 1 IN IP4 127.0.0.1',
  's=-',
  'c=IN IP4 127.0.0.1',
  't=0 0',
  'm=audio 40000 UDP/TLS/RTP/SAVPF 111',
  'a=ice-ufrag:abc',
  'a=fingerprint:sha-256 AA:BB',
  '',
].join('\r\n');

test('plain SDP is not secure media', () => {
  assert.equal(sdpMode(plainSdp), 'plain');
  assert.equal(hasSdesSrtp(plainSdp), false);
  assert.equal(hasSecureMedia(plainSdp), false);
});

test('SDES SRTP SDP is recognised as the sdes mode', () => {
  assert.equal(sdpMode(sdesSdp), 'sdes');
  assert.equal(hasSdesSrtp(sdesSdp), true);
  assert.equal(hasSecureMedia(sdesSdp), true);
});

test('a DTLS fingerprint counts as secure media for the mandatory check', () => {
  assert.equal(sdpMode(webrtcSdp), 'webrtc');
  assert.equal(hasSecureMedia(webrtcSdp), true);
});

test('an RTP/SAVP line without a crypto key is not enough', () => {
  const noKey = sdesSdp.replace(/^a=crypto:.*\r\n/m, '');
  assert.equal(hasSdesSrtp(noKey), false);
  assert.equal(hasSecureMedia(noKey), false);
});

test('a rejected m-line is ignored, but an active plain m-line fails', () => {
  const rejectedVideo = sdesSdp.replace('t=0 0', 't=0 0\r\nm=video 0 RTP/AVP 96');
  assert.equal(hasSdesSrtp(rejectedVideo), true);

  const plainVideo = sdesSdp.replace('t=0 0', 't=0 0\r\nm=video 50000 RTP/AVP 96');
  assert.equal(hasSdesSrtp(plainVideo), false);
  assert.equal(hasSecureMedia(plainVideo), false);
});

test('drachtio TLS transport token is recognised', () => {
  assert.equal(isTlsTransport('tls'), true);
  assert.equal(isTlsTransport('TLS'), true);
  assert.equal(isTlsTransport('udp'), false);
  assert.equal(isTlsTransport(undefined), false);
});
