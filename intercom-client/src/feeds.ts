// Feed groups (issue #10): a listen-only group such as programme sound or a
// commentary feed can be marked "duck while others talk" on this device. Its
// volume drops while anyone in another joined group (or on a direct call) is
// talking, then comes back up after a short hold so it doesn't flap between
// words. Pure logic only (no DOM, no React), so it can be tested in Node.

/** Volume factor applied to a ducked feed. */
export const FEED_DUCK_FACTOR = 0.3;
/** How long a feed stays ducked after the others stop talking. */
export const FEED_DUCK_HOLD_MS = 1500;

/**
 * Per-feed gate: `update` says whether the feed is ducked at `now`, given
 * whether others are talking at that moment. Talk keeps it ducked for
 * `holdMs` past the last moment anyone else was heard.
 */
export class DuckGate {
  private readonly holdMs: number;
  private until = 0;

  constructor(holdMs: number) {
    this.holdMs = holdMs;
  }

  update(now: number, othersTalking: boolean): boolean {
    if (othersTalking) this.until = now + this.holdMs;
    return now < this.until;
  }

  /** Epoch ms when the gate lets go, if nobody talks again before then. */
  releaseAt(): number {
    return this.until;
  }
}

/**
 * Whether any audible slot other than `feed` or a ticked feed is hearing audio.
 * Feeds carry sound continuously, so two ticked feeds must not duck each other;
 * a slot turned down to zero cannot be heard and must not duck anything either.
 */
export function othersTalking(feed: string, talking: string[], feeds: Iterable<string> = [],
                              audible: (slot: string) => boolean = () => true): boolean {
  const feedSlots = new Set(feeds);
  return talking.some((slot) => slot !== feed && !feedSlots.has(slot) && audible(slot));
}
