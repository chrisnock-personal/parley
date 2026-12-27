// Issue #100: which endpoints did not hang up, and how that is recorded.
// Pure helpers so endSession and its tests share one rule.

export interface HangupTarget { endpoint_id: string; name: string }

/** Names of the endpoints whose hang-up request was rejected or failed. */
export function failedHangups(targets: HangupTarget[], results: PromiseSettledResult<unknown>[]): string[] {
  return targets
    .filter((_, i) => results[i]?.status === 'rejected')
    .map(t => t.name);
}

/** The end reason as stored, with the endpoints that did not hang up named. */
export function endReasonWith(reason: string, failed: string[]): string {
  if (failed.length === 0) return reason;
  return `${reason} (hang-up failed: ${failed.join(', ')})`;
}
