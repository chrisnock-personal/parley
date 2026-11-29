// A stuck Companion button must not flood the PBX. One sliding window per
// control client id (not per IP -several buttons can share one panel), with
// no persistence: a backend restart resets the counters, which is fine for
// this short-window protection.
export const CONTROL_RATE_LIMIT = 10;
export const CONTROL_RATE_WINDOW_MS = 1000;

export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();

  constructor(private limit = CONTROL_RATE_LIMIT, private windowMs = CONTROL_RATE_WINDOW_MS) {}

  allow(key: string, now = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const kept = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length >= this.limit) {
      this.hits.set(key, kept);
      return false;
    }
    kept.push(now);
    this.hits.set(key, kept);
    return true;
  }

  /** How many requests this key may still make in the current window. */
  remaining(key: string, now = Date.now()): number {
    const kept = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    return Math.max(0, this.limit - kept.length);
  }

  /** Charge one request without checking the limit (used after a refusal). */
  record(key: string, now = Date.now()): void {
    const kept = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    kept.push(now);
    this.hits.set(key, kept);
  }

  reset(key?: string): void {
    if (key) this.hits.delete(key);
    else this.hits.clear();
  }
}

export const controlLimiter = new SlidingWindowLimiter();

// Refusals are cheaper to bound than to keep auditing: a bad token costs a
// DB lookup and an audit row, so cap those per source IP (the last address
// nginx appends to X-Forwarded-For, not a client-supplied first hop). Past the
// limit the request is refused with 429 BEFORE verification or auditing.
export const CONTROL_REFUSAL_LIMIT = 5;
export const CONTROL_REFUSAL_WINDOW_MS = 60_000;
export const controlRefusalLimiter = new SlidingWindowLimiter(
  CONTROL_REFUSAL_LIMIT, CONTROL_REFUSAL_WINDOW_MS);
