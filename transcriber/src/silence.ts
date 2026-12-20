// Which group members the transcriber must not hear. pbx-core's /status gives
// each group call `muted` (a console mute, issue #9) and `listener` (a member
// of a listen-only group, issue #21). Their media is blocked in rtpengine, but
// the transcriber's tap is on the member's own voice, which still reaches it
// (Check, parley #82: a muted member's speech was transcribed). So their audio
// is also dropped here, before the segmenter.

export interface MuteFlags { muted?: unknown; listener?: boolean }

export interface Silenceable { setSilenced(on: boolean): void }

export function isSilenced(c: MuteFlags): boolean {
  return Boolean(c.muted) || c.listener === true;
}

/** Applies one successful /status read to each tap. Call it only after a
 * successful read: when the read fails, nothing changes, so each tap keeps
 * its last known mute (index.ts returns early before calling this). */
export function applyStatus(taps: Iterable<[string, Silenceable]>, calls: Map<string, MuteFlags>): void {
  for (const [callId, tap] of taps) {
    const c = calls.get(callId);
    if (c) tap.setSilenced(isSilenced(c));
  }
}
