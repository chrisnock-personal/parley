// Pure rtpengine flag selection, kept separate from the ng socket wrapper so
// the flag policy can be unit-tested without opening a control connection.
// See rtpengine.ts for the call/answer choreography that uses these flags.
import type { MediaMode } from './sdpInspect';

export type Dir = 'offer' | 'answer';

export interface Leg {
  callId: string;
  fromTag: string;
  toTag?: string;
  sdp: string;
  mode?: MediaMode; // transport of the OUTGOING SDP for this hop; defaults to 'plain'
  // Force 'ICE-lite' onto this offer even though THIS leg's own mode is
  // 'plain' -needed when the OTHER leg of the call is webrtc but is only
  // ever shaped via a later answer() call, never its own offer() (e.g.
  // groups.ts: the one offer() call is always plain, for FreeSWITCH, but a
  // intercom client caller's leg -shaped later via answer() -still needs ICE-lite,
  // and 'ICE-lite' is only a valid ng key on 'offer' commands, so it has to
  // ride along on whichever offer() call exists for the whole session).
  // 'ICE-lite':'both' applies to both peers of the call regardless of which
  // leg's own SDP shape this particular offer() command is generating.
  iceLite?: boolean;
}

// Anchor + relay plain RTP/AVP. `replace` makes rtpengine substitute its own
// media IP/port into the SDP so both endpoints stream to rtpengine.
const PLAIN_RTP = {
  ICE: 'remove',
  'transport-protocol': 'RTP/AVP',
  replace: ['origin', 'session-connection'],
  'rtcp-mux': ['demux'],
};

// The intercom client's leg: real WebRTC. Boot-tested against the running rtpengine
// (ng offer with these flags) -it correctly returns a full DTLS-SRTP SDP
// (a=fingerprint/a=setup/ICE ufrag+pwd+candidates) with no extra image config.
//
// ICE stays 'force' (that flag only controls candidate stripping/insertion —
// 'lite' is NOT a valid value for it; rtpengine logs "Unknown 'ICE' flag
// encountered: 'lite'" and silently ignores it, confirmed against this
// deployment's 10.5.3.5 daemon). "ICE lite" mode is a SEPARATE dictionary
// key, 'ICE-lite', valid only on 'offer' commands (see WEBRTC_ICE_LITE below).
//
// Needed because intercom-client<->intercom-client calls (two simultaneous real WebRTC/DTLS
// legs bridged through rtpengine) reproducibly broke without it: acting as a
// full ICE agent, rtpengine ran its own connectivity checks and re-picked a
// candidate pair on one leg mid-call (its own logs: "ICE negotiated: new peer
// for component 1 is ...", happening AFTER that leg's DTLS-SRTP had already
// completed) -the already-negotiated crypto context for that leg got
// orphaned, so rtpengine could still receive media on it but never again
// encrypt/send outward on it ("SRTP output wanted, but no crypto suite was
// negotiated", forever; confirmed via tcpdump: real RTP flowing in on one
// leg, never forwarded to the other). rtpengine only ever has one address of
// its own, so ICE-lite (no connectivity checks or pair re-nomination on
// rtpengine's side, candidate selection left entirely to the browser) is the
// architecturally correct mode, not a workaround.
const WEBRTC = {
  ICE: 'force',
  'transport-protocol': 'UDP/TLS/RTP/SAVPF',
  'rtcp-mux': ['offer'],
  DTLS: 'passive',
  replace: ['origin', 'session-connection'],
};

// Only valid on 'offer' -enables ICE-lite towards both the peer this offer
// goes to and the peer that sent it, covering both legs from one call.
const WEBRTC_ICE_LITE_OFFER_ONLY = { 'ICE-lite': 'both' };

// SIP/TLS edge leg (#35): SDES SRTP with no DTLS or ICE. rtpengine generates
// the a=crypto keys and decrypts on this side; the internal leg stays plain
// RTP, so FreeSWITCH's UDP "intercom" profile needs no change. DTLS is off to
// stop rtpengine offering DTLS-SRTP as an alternative to SDES.
const SDES_RTP = {
  ICE: 'remove',
  'transport-protocol': 'RTP/SAVP',
  DTLS: 'off',
  'rtcp-mux': ['demux'],
  replace: ['origin', 'session-connection'],
};

export function flagsFor(leg: Leg, cmd: Dir) {
  const base = leg.mode === 'webrtc' ? WEBRTC : leg.mode === 'sdes' ? SDES_RTP : PLAIN_RTP;
  const wantsIceLite = cmd === 'offer' && (leg.mode === 'webrtc' || leg.iceLite);
  return wantsIceLite ? { ...base, ...WEBRTC_ICE_LITE_OFFER_ONLY } : base;
}

export { PLAIN_RTP, SDES_RTP };
