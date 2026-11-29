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

  reset(key?: string): void {
    if (key) this.hits.delete(key);
    else this.hits.clear();
  }
}

export const controlLimiter = new SlidingWindowLimiter();
