import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flagsFor, type Leg } from '../src/mediaFlags';
import { ownContactFor } from '../src/config';

const leg = (mode: Leg['mode'], iceLite = false): Leg => ({
  callId: 'call-1', fromTag: 'tag-1', sdp: 'v=0\r\n', mode, iceLite,
});

test('the sdes leg asks rtpengine for SDES SRTP without DTLS or ICE', () => {
  for (const cmd of ['offer', 'answer'] as const) {
    const flags: any = flagsFor(leg('sdes'), cmd);
    assert.equal(flags['transport-protocol'], 'RTP/SAVP');
    assert.equal(flags.DTLS, 'off');
    assert.equal(flags.ICE, 'remove');
    assert.equal(flags['ICE-lite'], undefined);
  }
});

test('plain and WebRTC leg flags are unchanged', () => {
  assert.equal((flagsFor(leg('plain'), 'offer') as any)['transport-protocol'], 'RTP/AVP');
  assert.equal((flagsFor(leg('webrtc'), 'offer') as any)['transport-protocol'], 'UDP/TLS/RTP/SAVPF');
  assert.equal((flagsFor(leg('webrtc'), 'offer') as any)['ICE-lite'], 'both');
  assert.equal((flagsFor(leg('sdes'), 'offer') as any)['ICE-lite'], undefined);
});

test('a TLS peer gets a routable sips Contact on 5061', () => {
  assert.equal(ownContactFor('tls'), '<sips:pbx-core@127.0.0.1:5061>');
  assert.equal(ownContactFor('udp'), '<sip:pbx-core@127.0.0.1:5063>');
});
