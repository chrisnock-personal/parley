# Transcriber: first-sentence-only lines (issue #16)

Investigated 2026-11-28. **No fix was invented**: neither of the two 2026-11-15
failures is reproducible, and the evidence collected at the time points away
from Parley's own code. This note records the path, the real candidates and
the diagnostics added so the next occurrence is distinguishable.

## What was checked

The two affected lines came back from whisper with only their first sentence.
The `TRANSCRIPT_DEBUG_DIR` dump showed the whole spoken line in the WAV sent
to whisper (5.68 s), a single `segments` entry, and no gate dropping anything
in Parley. Replaying that same WAV against the same whisper-server, from the
laptop and from inside the transcriber container with the same parameters
(`audio_ctx` 348, temperature 0, no prompt), returned both sentences 5/5
times; the next three live plays of the line were also whole.

Path from audio to stored text:

1. `transcriber/src/tap.ts` subscribes to each group member's own leg in
   rtpengine and decodes their RTP to 16 kHz PCM.
2. `transcriber/src/segmenter.ts` cuts utterances at a pause of
   `TRANSCRIPT_PAUSE_MS` (900 ms) or a maximum of
   `TRANSCRIPT_MAX_SEGMENT_MS` (12 s).
3. `transcriber/src/whisper.ts` adds 300 ms of leading silence, sends one
   `verbose_json` request at a time, applies per-segment confidence gates,
   joins the kept segments and cleans the text.
4. `transcriber/src/index.ts` applies same-room crosstalk filtering (per
   group, 8 s window) before `insertLine()` writes the transcript line.

## Real candidate causes

1. **whisper returned one segment.** This is what the original dumps proved,
   so Parley received no second sentence to store. Requests from Parley are
   serialised locally, but `:8090` is a shared whisper-server used by other
   projects; server-side state, GPU nondeterminism and concurrent requests
   remain untested. Parley carries no transcript text between requests
   (its only caches are group ids and display names).
2. **A later segment failed a confidence gate.** `no_speech_prob >= 0.5` or
   `avg_logprob <= -0.8` drops a segment before the join. Not what the dump
   showed, but previously invisible in production logs.
3. **The utterance was split.** A >900 ms pause between sentences, or the
   12 s maximum, produces two utterances; only the first may be stored if
   the second is later dropped.
4. **Text cleanup or crosstalk filtering.** `cleanWhisperText()` strips
   bracketed/parenthetical text and repetition loops from the whole
   utterance; `isCrosstalk()` drops a whole line when another member of the
   same group said something similar within 8 s. Neither truncates a line
   in the observed way.

## Diagnostics added (no behaviour change)

- One console line whenever a whisper response has more than one segment or
  any segment fails a gate: segment count, which segments were kept/dropped,
  the gate name and its probability. It deliberately does not log spoken
  words.
- A mismatch line when `response.text` has materially more words than the
  kept segments. Parley does **not** reconcile the mismatch from
  `response.text`: that would invent words whisper did not put in a
  segment.
- `TRANSCRIPT_DEBUG_DIR`'s JSON now also contains the raw `segments`,
  `response.text`, per-segment gate decisions and request parameters
  (`audio_ctx`, prompt, leading silence). As before, restrict the dump to a
  test extension with `TRANSCRIPT_DEBUG_EXT` and clear it afterwards: it
  contains people's voices.

`transcriber/test/whisper.test.js` checks a two-sentence `verbose_json`
response through a real local `/inference` endpoint, the text-only fallback,
and that a gate-dropped segment shows up in the decisions. `npm test` passes.

## Still unverified

The live failure itself, and what else was using whisper-server at the time.
If it recurs: keep `TRANSCRIPT_DEBUG_DIR` on for one test extension, then
read the new JSON (segments vs. `response.text`, gate decisions) and check
whisper-server's other clients around the same timestamp.
