// One group member's leg, tapped from rtpengine and cut into utterances.
//
// rtpengine's "subscribe request" for the member's From tag returns the audio
// that member RECEIVES (what they hear), not what they send. Check confirmed
// this against live rtpengine at 8de37bc: the tap on a member's leg returned
// the other party's voice, while two-way capture worked. So index.ts now
// subscribes on the other leg (calleeTag, 'fs' for a group), which should carry
// the member's own voice and makes the speaker label (call.from) correct. That
// direction still needs Check's live confirmation. The audio is already
// decrypted from the browser's DTLS-SRTP. The subscription only
// offers the codec the leg actually uses -browser legs into a group
// usually settle on G.722 (FreeSWITCH's pick) -and we take it as-is:
// rtpengine 10.5 rejects any subscription answer that would need
// transcoding ("Failed to process subscription answer"; pass-through
// works), so we decode Opus, G.722 (g722.ts) and G.711 ourselves, all to
// 16 kHz. We answer with a local UDP port and that codec, and hand the
// decoded audio to segmenter.ts, which decides speech and cuts utterances.
// A member muted from the console (or a listener) still SENDS audio, and the
// subscription carries it, so the tap drops it itself: setSilenced() ends the
// sentence in progress with only what was said before the mute and ignores
// everything until unmuted. Browser push-to-talk sends silence, which never
// forms a segment, so it costs nothing.
import dgram from 'dgram';
import { Decoder } from '@evan/opus';
import Client from 'rtpengine-client';
import { config } from './config';
import { g711To16k, SAMPLE_RATE } from './audio';
import { G722Decoder } from './g722';
import { rtpPayload } from './rtp';
import { isFromSource, MediaSource, negotiatedSource } from './mediaSource';
import { Segmenter, Utterance } from './segmenter';

export type { Utterance } from './segmenter';

const ng = new (Client as any).Client();

type Codec = { pt: number; kind: 'opus' | 'g722' | 'pcmu' | 'pcma'; rtpmap: string };

function pickCodec(offer: string): Codec | null {
  const rtpmaps = [...offer.matchAll(/^a=rtpmap:(\d+) ([^\r\n]+)/gm)].map((m) => ({ pt: +m[1], name: m[2] }));
  const opus = rtpmaps.find((r) => /^opus\/48000/i.test(r.name));
  if (opus) return { pt: opus.pt, kind: 'opus', rtpmap: opus.name };
  const offered = offer.match(/^m=audio \d+ \S+ ([\d ]+)/m)?.[1].split(' ').map(Number) ?? [];
  if (offered.includes(9)) return { pt: 9, kind: 'g722', rtpmap: 'G722/8000' };
  if (offered.includes(0)) return { pt: 0, kind: 'pcmu', rtpmap: 'PCMU/8000' };
  if (offered.includes(8)) return { pt: 8, kind: 'pcma', rtpmap: 'PCMA/8000' };
  return null;
}

export class MemberTap {
  private sock = dgram.createSocket('udp4');
  private toTag: string | null = null;
  private codec: Codec | null = null;
  /** rtpengine's media address and port: the only sender we accept (#67). */
  private source: MediaSource | null = null;
  private warnedForeign = false;
  private opus: Decoder | null = null;
  private g722: G722Decoder | null = null;
  private segmenter: Segmenter;
  private stopped = false;
  /** Wall clock of the first audio packet: how late the tap started. */
  firstAudioAt: number | null = null;

  constructor(
    readonly callId: string,
    private readonly tag: string,
    onUtterance: (u: Utterance) => void,
  ) {
    this.segmenter = new Segmenter({ pauseMs: config.pauseMs, maxSegmentMs: config.maxSegmentMs }, onUtterance);
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.sock.bind(0, config.mediaIp, resolve));
    const port = this.sock.address().port;

    const req = await ng.subscribeRequest(config.rtpengine.port, config.rtpengine.host, {
      'call-id': this.callId, 'from-tags': [this.tag],
      ICE: 'remove', 'transport-protocol': 'RTP/AVP', 'rtcp-mux': ['demux'],
    });
    if (req.result !== 'ok') throw new Error(`subscribe request: ${req['error-reason'] || req.result}`);
    this.toTag = req['to-tag'];
    this.codec = pickCodec(req.sdp);
    if (!this.codec) throw new Error(`no Opus, G.722 or G.711 on offer: ${req.sdp.match(/^m=.*$/m)?.[0]}`);
    // Without rtpengine's address we cannot tell its packets from anyone
    // else's, so refuse to tap rather than accept packets from any sender.
    this.source = negotiatedSource(req.sdp);
    if (!this.source) throw new Error('no media address in subscribe request');
    if (this.codec.kind === 'opus') this.opus = new Decoder({ channels: 1, sample_rate: SAMPLE_RATE });
    if (this.codec.kind === 'g722') this.g722 = new G722Decoder();

    // The answer must also accept telephone-event when it's on offer: rtpengine
    // treats dropping it as a change it can't make on a subscription and
    // rejects the whole answer. Its packets are ignored on receipt (onRtp).
    const dtmf = req.sdp.match(/^a=rtpmap:(\d+) (telephone-event\/\d+)/m);
    const dtmfFmtp = dtmf && req.sdp.match(new RegExp(`^a=fmtp:${dtmf[1]} [^\r\n]+`, 'm'));
    const answer = [
      'v=0', `o=- ${Date.now()} 1 IN IP4 ${config.mediaIp}`, 's=transcriber', `c=IN IP4 ${config.mediaIp}`, 't=0 0',
      `m=audio ${port} RTP/AVP ${this.codec.pt}${dtmf ? ` ${dtmf[1]}` : ''}`,
      `a=rtpmap:${this.codec.pt} ${this.codec.rtpmap}`,
      ...(dtmf ? [`a=rtpmap:${dtmf[1]} ${dtmf[2]}`, ...(dtmfFmtp ? [dtmfFmtp[0]] : [])] : []),
      'a=recvonly', '',
    ].join('\r\n');
    const ans = await ng.subscribeAnswer(config.rtpengine.port, config.rtpengine.host, {
      'call-id': this.callId, 'to-tag': this.toTag, sdp: answer,
    });
    if (ans.result !== 'ok') throw new Error(`subscribe answer: ${ans['error-reason'] || ans.result}`);

    this.sock.on('message', (msg, from) => this.onRtp(msg, from));
  }

  private onRtp(msg: Buffer, from: { address: string; port: number }) {
    if (this.stopped) return;
    // Only rtpengine's own media is ours to decode (#67). Anything else on
    // the LAN that reaches the port is dropped; warn once so a mismatch in
    // the advertised address shows up in the log instead of as silence.
    if (!this.source || !isFromSource(this.source, from)) {
      if (!this.warnedForeign) {
        this.warnedForeign = true;
        console.warn(`tap ${this.callId}: dropping RTP from ${from.address}:${from.port} (expected ${this.source?.address}:${this.source?.port})`);
      }
      return;
    }
    // All header reads are bounded in rtpPayload: a truncated CSRC list or
    // extension must not throw out of this UDP callback and kill the process.
    const payload = rtpPayload(msg);
    if (!payload) return;
    const pt = msg[1] & 0x7f;
    if (!this.codec || pt !== this.codec.pt) return; // RTCP, telephone-event, comfort noise...
    this.firstAudioAt ??= Date.now();

    let pcm: Int16Array;
    try {
      if (this.opus) {
        const out = this.opus.decode(payload);
        pcm = new Int16Array(out.buffer, out.byteOffset, out.byteLength >> 1).slice();
      } else if (this.g722) {
        pcm = this.g722.decode(payload);
      } else {
        pcm = g711To16k(payload, this.codec.kind === 'pcma');
      }
    } catch {
      return; // a corrupt packet -skip it
    }
    this.segmenter.push(pcm);
  }

  /** Muted or listen-only: nothing is transcribed and the member is not shown as talking. */
  setSilenced(on: boolean): void {
    this.segmenter.setSilenced(on);
  }

  /** Speaking now, or within the last `holdMs` (bridges the gaps between
   * words so the indicator doesn't flicker). A silenced member never shows
   * as talking. */
  isTalking(holdMs: number): boolean {
    return !this.stopped && !this.segmenter.isSilenced && Date.now() - this.segmenter.lastSpeechAt < holdMs;
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.segmenter.finish();
    this.sock.close();
    if (this.toTag) {
      try {
        await ng.unsubscribe(config.rtpengine.port, config.rtpengine.host, { 'call-id': this.callId, 'to-tag': this.toTag });
      } catch { /* the call may already be gone */ }
    }
  }
}
