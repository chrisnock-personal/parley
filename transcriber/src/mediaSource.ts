// Where rtpengine sends a subscription's media from (issue #67). The tap
// binds a UDP port on MEDIA_IP, which is the LAN address, so any host on the
// LAN could send packets to it. The subscribe answer tells us the one source
// rtpengine uses: its c= address and m=audio port. Packets from anywhere else
// are dropped before they reach the decoder. Kept apart from tap.ts (which
// opens rtpengine and a UDP socket) so the check can be tested alone, like
// rtp.ts.

export type MediaSource = { address: string; port: number };

/** The address and port rtpengine sends media from, read from its subscribe
 * SDP. A media-level c= line overrides the session-level one. Null when the
 * SDP has no audio section, no usable port, or no connection address. */
export function negotiatedSource(sdp: string): MediaSource | null {
  const lines = sdp.split(/\r?\n/);
  const audioAt = lines.findIndex((l) => l.startsWith('m=audio '));
  if (audioAt < 0) return null;

  const port = Number(lines[audioAt].split(' ')[1]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;

  // Media-level c= comes after m= and before the next m=; session-level c=
  // comes before the first m=.
  let connection = '';
  for (let i = audioAt + 1; i < lines.length && !lines[i].startsWith('m='); i++) {
    if (lines[i].startsWith('c=')) { connection = lines[i]; break; }
  }
  if (!connection) {
    connection = lines.slice(0, audioAt).find((l) => l.startsWith('c=')) ?? '';
  }
  // c=IN IP4 <address>[/ttl[/count]]
  const parts = connection.slice(2).split(' ');
  if (parts.length < 3 || parts[0] !== 'IN') return null;
  const address = parts[2].split('/')[0];
  if (!address) return null;

  return { address, port };
}

/** True when a packet's sender is exactly the negotiated source. */
export function isFromSource(expected: MediaSource, from: { address: string; port: number }): boolean {
  return from.port === expected.port && from.address === expected.address;
}
