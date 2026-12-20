// Tells the transcriber to re-read /status now, instead of on its next poll:
// when a member joins a group (so their first words are tapped), and when a
// member is muted or unmuted (so a muted member's words stop at once).
import { config } from './config';

/** Fire-and-forget: a transcriber that's down or slow must never affect a call. */
export function pokeTranscriber(): void {
  if (!config.transcriberPokeUrl) return;
  fetch(config.transcriberPokeUrl, {
    method: 'POST',
    signal: AbortSignal.timeout(500),
    headers: { Authorization: `Bearer ${config.admin.token}` },
  }).catch(() => { /* it polls anyway */ });
}
