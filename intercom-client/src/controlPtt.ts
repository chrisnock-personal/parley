// Issue #8 / review: a control-initiated PTT is a held state, and `ptt/up`
// can be lost (Companion crash, button box reboot, network drop). Never let a
// lost release leave a desk mic open: every `down` starts (or refreshes) a
// bounded hold, and the client releases itself when the timer fires.
//
// The clock and timer functions are injectable so the test can advance time
// without waiting 45 seconds; App.tsx supplies the browser's real ones.
import { createElement } from 'react';

export const CONTROL_PTT_MAX_HOLD_MS = 45_000;

type TimerHandle = unknown;
interface Hold {
  expiresAt: number;
  timer: TimerHandle;
}
export interface ControlPttOptions {
  maxHoldMs?: number;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => TimerHandle;
  cancel?: (handle: TimerHandle) => void;
  onExpire?: (code: string) => void;
}

export class ControlPttHold {
  private held = new Map<string, Hold>();
  private readonly opts: ControlPttOptions;

  constructor(opts: ControlPttOptions = {}) { this.opts = opts; }

  private get now(): () => number { return this.opts.now ?? (() => Date.now()); }
  private get maxHoldMs(): number { return this.opts.maxHoldMs ?? CONTROL_PTT_MAX_HOLD_MS; }
  private get schedule(): (fn: () => void, ms: number) => TimerHandle {
    return this.opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  }
  private get cancel(): (handle: TimerHandle) => void {
    return this.opts.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** A fresh down is a keep-alive: same mic, new deadline. */
  down(code: string): void {
    const previous = this.held.get(code);
    if (previous) this.cancel(previous.timer);
    const hold: Hold = { expiresAt: this.now() + this.maxHoldMs, timer: null };
    hold.timer = this.schedule(() => {
      // Ignore a stale timer if this hold was released or refreshed already.
      if (this.held.get(code) !== hold) return;
      this.held.delete(code);
      this.opts.onExpire?.(code);
    }, this.maxHoldMs);
    this.held.set(code, hold);
  }

  /** Explicit up. Returns false if this client wasn't holding that group. */
  up(code: string): boolean {
    const hold = this.held.get(code);
    if (!hold) return false;
    this.cancel(hold.timer);
    this.held.delete(code);
    return true;
  }

  isHeld(code: string): boolean { return this.held.has(code); }
  heldCodes(): string[] { return [...this.held.keys()]; }

  secondsLeft(code: string): number {
    const hold = this.held.get(code);
    return hold ? Math.max(0, Math.ceil((hold.expiresAt - this.now()) / 1000)) : 0;
  }

  /** Window blur / unmount: release everything and report which codes to mute. */
  releaseAll(): string[] {
    const codes = this.heldCodes();
    for (const code of codes) this.up(code);
    return codes;
  }
}

/** Visible desk notice while a control hold is active. */
export function ControlTalkingNotice({ secondsLeft }: { secondsLeft: number }) {
  return createElement('span', { className: 'control-talking', role: 'status' },
    `Talking via control panel · auto-releases in ${Math.max(0, secondsLeft)}s`);
}
