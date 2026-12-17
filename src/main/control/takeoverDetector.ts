// "My input always wins" (spec section 11). While Do mode acts, this watches
// for the user's own mouse or keyboard and reports a takeover at once.
//
// The agent's own input is told apart in two ways: anything during an action
// or just after it is ignored, and the mouse only counts once it is away from
// where the agent last left it.

import type { Point } from '../screen/types';

export interface TakeoverSource {
  /** True while the agent is injecting input. */
  readonly busy: boolean;
  /** Milliseconds since the agent's last action finished. */
  readonly msSinceInput: number;
  /** Where the agent last left the mouse. */
  readonly lastAgentPosition: Point | undefined;
  cursor(): Point;
}

export interface TakeoverOptions {
  /** How far the mouse may drift from the agent's position, in points. */
  tolerancePx: number;
  /** Ignore input this soon after an agent action (it may still arrive). */
  graceMs: number;
  pollMs: number;
}

export class TakeoverDetector {
  private timer: ReturnType<typeof setInterval> | undefined;
  private onTakeover: ((why: 'mouse' | 'keyboard') => void) | undefined;
  private baseline: Point | undefined;

  constructor(
    private readonly src: TakeoverSource,
    private readonly opts: TakeoverOptions,
  ) {}

  get watching(): boolean {
    return this.onTakeover !== undefined;
  }

  start(onTakeover: (why: 'mouse' | 'keyboard') => void): void {
    this.stop();
    this.onTakeover = onTakeover;
    // Before the agent moves the mouse, the reference is where it is now.
    this.baseline = this.src.cursor();
    this.timer = setInterval(() => this.check(), this.opts.pollMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.onTakeover = undefined;
  }

  /** Call for every key the user's keyboard sends (from the global hook). */
  keyPressed(): void {
    if (!this.onTakeover || this.inAgentWindow()) return;
    this.fire('keyboard');
  }

  /** One poll; public for tests. */
  check(): void {
    if (!this.onTakeover || this.inAgentWindow()) return;
    const ref = this.src.lastAgentPosition ?? this.baseline;
    if (!ref) return;
    const p = this.src.cursor();
    if (Math.hypot(p.x - ref.x, p.y - ref.y) > this.opts.tolerancePx) this.fire('mouse');
  }

  private inAgentWindow(): boolean {
    return this.src.busy || this.src.msSinceInput < this.opts.graceMs;
  }

  private fire(why: 'mouse' | 'keyboard'): void {
    const cb = this.onTakeover;
    this.stop();
    cb?.(why);
  }
}
