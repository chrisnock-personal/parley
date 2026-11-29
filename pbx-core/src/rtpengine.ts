// Thin wrapper over the rtpengine ng control protocol.
//
// Stations (container-sip-endpoint, intercom-endpoint) signal over WebSocket
// (JsSIP) but their MEDIA is PLAIN RTP/AVP over raw dgram sockets -no
// ICE/DTLS. The intercom client (a real browser) is the one WebRTC leg in this
// system: real getUserMedia + RTCPeerConnection, DTLS-SRTP mandatory. SIP/TLS
// phones (#35) are a third shape: SDES SRTP (RTP/SAVP + a=crypto) terminated
// here, with plain RTP onwards to FreeSWITCH. Each call's two legs can be a
// mix of any of these, so every rtpengine offer/answer call must be told which
// shape to produce for THAT hop -see Leg['mode']. rtpengine bridges each
// encrypted form <-> plain RTP automatically; this file only picks flags.

import Client from 'rtpengine-client';
import { config } from './config';
import { flagsFor, PLAIN_RTP, SDES_RTP, type Dir, type Leg } from './mediaFlags';

const client = new (Client as any).Client();

export type { Dir, Leg } from './mediaFlags';

function baseOpts(leg: Leg) {
  return {
    'call-id': leg.callId,
    'from-tag': leg.fromTag,
    ...(leg.toTag ? { 'to-tag': leg.toTag } : {}),
    sdp: leg.sdp,
  };
}

async function ng(cmd: Dir, leg: Leg) {
  const opts = { ...baseOpts(leg), ...flagsFor(leg, cmd) };
  const res = await client[cmd](config.rtpengine.port, config.rtpengine.host, opts);
  if (res.result !== 'ok') {
    throw new Error(`rtpengine ${cmd} failed: ${JSON.stringify(res)}`);
  }
  return res.sdp as string;
}

/** Anchor the caller's SDP; returns the SDP to offer onward to the callee. */
export function offer(leg: Leg) {
  return ng('offer', leg);
}

/** Anchor the callee's answer; returns the SDP to return to the caller. */
export function answer(leg: Leg) {
  return ng('answer', leg);
}

/** Tear the media session down. */
export async function del(callId: string, fromTag: string) {
  try {
    await client.delete(config.rtpengine.port, config.rtpengine.host, {
      'call-id': callId,
      'from-tag': fromTag,
    });
  } catch {
    /* best-effort teardown */
  }
}

// ---- Media subscriptions (SIP-REC) -----------------------------------------
// rtpengine's "subscribe request" hands a consumer its own copy of the media
// SENT by the given legs (monologues), already decrypted from any WebRTC
// DTLS-SRTP. It returns an SDP offer (one sendonly m-line per subscribed
// leg) plus a new to-tag identifying the subscription; the consumer's answer
// goes back via "subscribe answer". Used by siprec.ts. The transcriber
// service drives the same commands itself for group members' voices.

/** Remote mute (issue #9): stop forwarding the media a call's party sends
 * (block media from that from-tag), or start again. */
export async function setBlocked(callId: string, fromTag: string, blocked: boolean): Promise<void> {
  const opts = { 'call-id': callId, 'from-tag': fromTag };
  const res = blocked
    ? await client.blockMedia(config.rtpengine.port, config.rtpengine.host, opts)
    : await client.unblockMedia(config.rtpengine.port, config.rtpengine.host, opts);
  if (res?.result !== 'ok') throw new Error(`rtpengine ${blocked ? 'block' : 'unblock'} media: ${res?.['error-reason'] || res?.result}`);
}

export interface Subscription { sdp: string; toTag: string }

/** `secure` is set for a `sips:` SIP-REC destination (#35): the SRS gets its
 * own SDES key while the subscription still receives decrypted media from the
 * call's legs. */
export async function subscribeRequest(callId: string, fromTags: string[], extraFlags: string[] = [], secure = false): Promise<Subscription> {
  const res = await client.subscribeRequest(config.rtpengine.port, config.rtpengine.host, {
    'call-id': callId,
    'from-tags': fromTags,
    flags: extraFlags,
    ...(secure ? SDES_RTP : PLAIN_RTP),
  });
  if (res.result !== 'ok') throw new Error(`rtpengine subscribe request failed: ${JSON.stringify(res)}`);
  return { sdp: res.sdp as string, toTag: res['to-tag'] as string };
}

export async function subscribeAnswer(callId: string, toTag: string, sdp: string): Promise<void> {
  const res = await client.subscribeAnswer(config.rtpengine.port, config.rtpengine.host, {
    'call-id': callId,
    'to-tag': toTag,
    sdp,
  });
  if (res.result !== 'ok') throw new Error(`rtpengine subscribe answer failed: ${JSON.stringify(res)}`);
}

export async function unsubscribe(callId: string, toTag: string): Promise<void> {
  try {
    await client.unsubscribe(config.rtpengine.port, config.rtpengine.host, { 'call-id': callId, 'to-tag': toTag });
  } catch {
    /* best-effort -the call may already be gone */
  }
}
