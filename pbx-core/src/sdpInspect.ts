// Cheap SDP inspection to tell a real WebRTC leg (browser intercom client) apart from
// a plain-RTP leg (container-sip-endpoint / intercom-endpoint stations),
// without pbx-core needing any database access to look up an endpoint's kind.
//
// Only useful for a leg whose SDP already exists (i.e. the caller's INVITE
// body) -it CANNOT tell you the mode to use for an SDP you're about to
// generate for a callee who hasn't answered yet. For that direction, the
// mode has to be known in advance -see registrar.ts's Binding.mediaMode,
// captured from a REGISTER-time hint.
//
// Issue #35 adds a third shape: a SIP/TLS phone using SDES SRTP. rtpengine
// terminates SDES at the SIP edge and hands plain RTP to FreeSWITCH, so that
// leg is distinct from both plain stations and DTLS-SRTP browsers.
export type MediaMode = 'plain' | 'webrtc' | 'sdes';

/** 'tls' is drachtio's protocol token for SIP over TLS on the 5061 contact. */
export function isTlsTransport(protocol: string | null | undefined): boolean {
  return (protocol ?? '').toLowerCase() === 'tls';
}

function mediaSections(sdp: string | null | undefined): string[] {
  // Lookahead keeps the `m=` prefix on each section (a plain split would eat it).
  return (sdp ?? '').split(/(?=^m=)/m).filter((section) => section.startsWith('m='));
}

function isActive(section: string): boolean {
  // m=<media> <port> <proto> ... ; port 0 rejects that media.
  return !/^m=\S+\s+0\s/.test(section);
}

/** True when every active m-line offers SRTP with an SDES key. */
export function hasSdesSrtp(sdp: string | null | undefined): boolean {
  const sections = mediaSections(sdp).filter(isActive);
  return sections.length > 0 && sections.every((section) => {
    const proto = section.match(/^m=\S+\s+\d+\s+(\S+)/)?.[1] ?? '';
    return /^RTP\/SAVP[F]?$/i.test(proto) && /^a=crypto:\d+\s+\S+/im.test(section);
  });
}

/** DTLS-SRTP browsers still satisfy the mandatory-SRTP rule for TLS calls. */
export function hasSecureMedia(sdp: string | null | undefined): boolean {
  return hasSdesSrtp(sdp) || (!!sdp && /a=fingerprint:/i.test(sdp));
}

export function sdpMode(sdp: string | null | undefined): MediaMode {
  if (!sdp) return 'plain';
  if (sdp.includes('a=ice-ufrag') || sdp.includes('a=fingerprint')) return 'webrtc';
  return hasSdesSrtp(sdp) ? 'sdes' : 'plain';
}
