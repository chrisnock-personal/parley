// src/middleware/loginThrottle.ts -slows password guessing on the console
// login and the client login (#66). Failed sign-ins are counted per source
// address and per account. Too many failures in a window locks that key for a
// while: the right password is refused too until the lock ends. Each login
// route asks retryAfter() before it checks the password, then reports the
// result with failed() or succeeded().
export interface ThrottleLimits {
  maxFailures: number;
  windowMs: number;
  lockMs: number;
}

// A NAT or office can share one address, so the address limit is generous.
// The account limit is tight, since a password guess targets one account.
export const IP_LIMITS: ThrottleLimits = { maxFailures: 50, windowMs: 15 * 60_000, lockMs: 15 * 60_000 };
export const ACCOUNT_LIMITS: ThrottleLimits = { maxFailures: 10, windowMs: 15 * 60_000, lockMs: 15 * 60_000 };

const MAX_TRACKED_KEYS = 10_000;

interface Bucket { windowStart: number; count: number; lockedUntil: number; }

export class LoginThrottle {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly scope: string,
    private readonly ipLimits: ThrottleLimits = IP_LIMITS,
    private readonly accountLimits: ThrottleLimits = ACCOUNT_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Tracked keys right now (bounded by MAX_TRACKED_KEYS). */
  get size(): number { return this.buckets.size; }

  /** Seconds until this sign-in may be tried, or 0 when it may. */
  retryAfter(ip: string, account: string): number {
    const now = this.now();
    const until = Math.max(
      this.lockedUntil(this.ipKey(ip)),
      this.lockedUntil(this.accountKey(account)),
    );
    return until > now ? Math.ceil((until - now) / 1000) : 0;
  }

  /** Counts one failed password check. Returns true if this failure started a lock. */
  failed(ip: string, account: string): boolean {
    const now = this.now();
    const lockedIp = this.count(this.ipKey(ip), this.ipLimits, now);
    const lockedAccount = this.count(this.accountKey(account), this.accountLimits, now);
    return lockedIp || lockedAccount;
  }

  /** A good password clears the account's failures. */
  succeeded(account: string): void {
    this.buckets.delete(this.accountKey(account));
  }

  private ipKey(ip: string): string { return `${this.scope}|ip|${ip || 'unknown'}`; }
  private accountKey(account: string): string { return `${this.scope}|acct|${String(account ?? '').trim().toLowerCase()}`; }

  private lockedUntil(key: string): number {
    return this.buckets.get(key)?.lockedUntil ?? 0;
  }

  private count(key: string, limits: ThrottleLimits, now: number): boolean {
    let b = this.buckets.get(key);
    if (!b || now - b.windowStart > limits.windowMs) {
      // A new window starts, but a lock still running must keep running.
      b = { windowStart: now, count: 0, lockedUntil: b?.lockedUntil ?? 0 };
    }
    b.count += 1;
    let started = false;
    if (b.count >= limits.maxFailures && b.lockedUntil <= now) {
      b.lockedUntil = now + limits.lockMs;
      started = true;
    }
    this.buckets.delete(key); // re-insert, so the least recently failed key is evicted first
    this.buckets.set(key, b);
    while (this.buckets.size > MAX_TRACKED_KEYS) this.buckets.delete(this.buckets.keys().next().value as string);
    return started;
  }
}

/** Shared 429 reply for a locked sign-in. The wording says nothing about whether the account exists. */
export function sendLoginLocked(res: any, seconds: number): void {
  res.set('Retry-After', String(seconds));
  res.status(429).json({ error: 'Too many failed sign-in attempts. Try again later.' });
}
