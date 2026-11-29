// Client for the shared whisper.cpp whisper-server (POST /inference).
// Requests run one at a time: the server is shared with other projects on
// this host and runs on CPU, so a queue keeps us from piling onto it. A
// failed segment is logged and dropped -transcription is best-effort.
//
// Whisper will happily invent text for audio that isn't speech (noise,
// music, a beep), so every result goes through three gates, in order:
//  1. the segment's own level (RMS) -near-silence is never sent at all;
//  2. whisper's per-segment confidence (verbose_json): a high no_speech_prob
//     or a low avg_logprob is dropped;
//  3. cleanWhisperText(): markers like [Music], prompt echoes, a lone "you",
//     and repetition loops.
// There is deliberately NO prompt by default. Measured 2026-10-18 on this
// whisper-server: with the old prompt, pure noise scored no_speech_prob 0.00
// (so gate 2 could never fire) and live audio came back as an echo of the
// prompt ("welcome to the broadcast production crew"); without it, the same
// noise scored 0.60-0.67. TRANSCRIPT_PROMPT can still opt back in.
import fs from 'fs';
import path from 'path';
import { config } from './config';
import { cleanWhisperText, rms, toWav, SAMPLE_RATE } from './audio';

// Below this RMS a segment is treated as silence and never sent. Same
// threshold as CallRaven.
const SILENCE_RMS = 150;
const FULL_AUDIO_CTX = 1500;
// Silence put in front of every clip. Whisper skips or clips the opening
// words of a clip whose speech starts at its first sample: measured
// 2026-11-15 (issue #3) on a live 6.3 s line, it returned only the second
// sentence ("floor is the guest seated and miked."); with 300 or 500 ms of
// silence first it returned all of it. The segmenter's pre-roll only helps
// when audio arrived before the speech, and a sender that sends no packets
// between transmissions (CallRaven, some browsers) leaves it empty.
const LEAD_SILENCE_MS = 300;
// Gate 2 thresholds. Real speech measured nsp ~0.05 / logprob ~-0.04;
// noise ~0.6-0.8 / -0.3 to -0.5.
const MAX_NO_SPEECH_PROB = 0.5;
const MIN_AVG_LOGPROB = -0.8;

interface WhisperSegment { text: string; no_speech_prob?: number; avg_logprob?: number }

export interface WhisperVerdict {
  text: string | null;
  segments: WhisperSegment[];
  decisions: { index: number; noSpeechProb: number; avgLogprob: number; kept: boolean; reason: string | null }[];
  responseText: string | null;
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Whisper's response -> the text we store. Exported so the multi-sentence
 * regression test can exercise the real gate/join logic without a server. */
export function whisperVerdict(body: { segments?: WhisperSegment[]; text?: string }, prompt: string): WhisperVerdict {
  const segments = body.segments ?? [{ text: body.text ?? '' }];
  const decisions = segments.map((s, index) => {
    const noSpeechProb = s.no_speech_prob ?? 0;
    const avgLogprob = s.avg_logprob ?? 0;
    const reason = noSpeechProb >= MAX_NO_SPEECH_PROB ? 'no_speech_prob'
      : avgLogprob <= MIN_AVG_LOGPROB ? 'avg_logprob' : null;
    return { index, noSpeechProb, avgLogprob, kept: !reason, reason };
  });
  const keptText = segments.filter((_, i) => decisions[i].kept).map((s) => s.text).join(' ');
  return { text: cleanWhisperText(keptText, prompt) || null, segments, decisions, responseText: body.text ?? null };
}

let queue: Promise<unknown> = Promise.resolve();
let debugSeq = 0;

/** `who` (extension, group) only labels the optional debug dump. */
export function transcribe(pcm: Int16Array, who: { extension: string; group: string }): Promise<string | null> {
  if (rms(pcm) < SILENCE_RMS) return Promise.resolve(null);
  const run = queue.then(() => infer(pcm, who), () => infer(pcm, who));
  queue = run.catch(() => undefined);
  return run;
}

async function infer(speech: Int16Array, who: { extension: string; group: string }): Promise<string | null> {
  const pcm = new Int16Array(LEAD_SILENCE_MS * SAMPLE_RATE / 1000 + speech.length);
  pcm.set(speech, pcm.length - speech.length);
  const seconds = pcm.length / SAMPLE_RATE;
  const wav = toWav(pcm);
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'segment.wav');
  form.append('response_format', 'verbose_json');
  form.append('language', 'en');
  form.append('temperature', '0');
  if (config.prompt) form.append('prompt', config.prompt);
  // Size the encoder to the clip (CallRaven's audioCtxFor): much faster for
  // the short segments live talkback produces.
  const audioCtx = Math.min(FULL_AUDIO_CTX, Math.ceil(seconds * 50) + 64);
  form.append('audio_ctx', String(audioCtx));
  try {
    const res = await fetch(`${config.whisperUrl}/inference`, {
      method: 'POST', body: form, signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = await res.json() as { segments?: WhisperSegment[]; text?: string };
    const verdict = whisperVerdict(body, config.prompt);
    const dropped = verdict.decisions.filter((d) => !d.kept);
    // Issue #16: a line stored as only its first sentence used to leave no
    // trace beyond the debug dump (which is off in production). Report how
    // many segments whisper sent and which gate dropped what, without
    // logging people's words. Never rewrite the response: a mismatch here
    // is evidence to investigate, not something to paper over.
    if (verdict.segments.length > 1 || dropped.length) {
      const why = dropped.map((d) => `#${d.index + 1} ${d.reason} ${d.reason === 'no_speech_prob' ? d.noSpeechProb.toFixed(2) : d.avgLogprob.toFixed(2)}`);
      console.log(`[whisper] ${seconds.toFixed(1)}s: ${verdict.segments.length} segment(s), ${verdict.segments.length - dropped.length} kept${why.length ? `, dropped ${why.join(', ')}` : ''}`);
    }
    if (verdict.responseText && wordCount(verdict.responseText) > wordCount(verdict.text ?? '') + 1) {
      console.log(`[whisper] ${seconds.toFixed(1)}s: response.text has ${wordCount(verdict.responseText)} words but kept segments have ${wordCount(verdict.text ?? '')}; not reconciled (see #16)`);
    }
    debugDump(wav, seconds, verdict, who, audioCtx);
    return verdict.text;
  } catch (err) {
    console.error(`[whisper] ${seconds.toFixed(1)}s segment failed: ${(err as Error).message}`);
    return null;
  }
}

// TRANSCRIPT_DEBUG_DIR set: keep each sent segment's audio and whisper's
// verdict (kept or dropped, and why), to trace an odd line back to the
// sound that produced it. This records people's voices: limit it to one
// test extension with TRANSCRIPT_DEBUG_EXT, and clear the directory after.
function debugDump(wav: Buffer, seconds: number, verdict: WhisperVerdict,
  who: { extension: string; group: string }, audioCtx: number) {
  if (!config.debugDir) return;
  if (config.debugExt && who.extension !== config.debugExt) return;
  try {
    fs.mkdirSync(config.debugDir, { recursive: true });
    const base = path.join(config.debugDir, `${Date.now()}-${debugSeq++}-${who.extension}-${who.group}`);
    fs.writeFileSync(`${base}.wav`, wav);
    fs.writeFileSync(`${base}.json`, JSON.stringify({ ...who, seconds,
      request: { audioCtx, leadSilenceMs: LEAD_SILENCE_MS, temperature: 0, responseFormat: 'verbose_json', prompt: config.prompt || null },
      kept: verdict.text, decisions: verdict.decisions, segments: verdict.segments, responseText: verdict.responseText }, null, 2));
  } catch (err) {
    console.error('[whisper] debug dump failed:', (err as Error).message);
  }
}
