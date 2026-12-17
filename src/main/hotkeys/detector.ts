// Pure push-to-talk logic, fed with raw key events. No native code here, so
// it is unit tested.
//
// Push to talk = hold two modifier keys together (either side), Control and
// Option/Alt by default; the panel offers other pairs.
// - 'down'   both are held
// - 'up'     one is released after a hold of at least minHoldMs
// - 'cancel' released too soon, or another key was pressed during the hold
//            (the user was typing a shortcut such as Ctrl+Alt+T)
// - 'escapeTwice' Escape pressed twice within the window

export type HotkeyEvent = 'down' | 'up' | 'cancel' | 'escapeTwice';

export interface KeyCodes {
  /** Either key code of the first modifier (left or right). */
  first: readonly number[];
  second: readonly number[];
  escape: number;
  /** Other modifiers that may be held without cancelling (shift, meta). */
  ignorable: readonly number[];
}

export interface DetectorOptions {
  codes: KeyCodes;
  minHoldMs: number;
  escapeTwiceWindowMs: number;
  now?: () => number;
}

export class PushToTalkDetector {
  private readonly held = new Set<number>();
  private active = false;
  private cancelled = false;
  private downAt = 0;
  private lastEscapeAt = -Infinity;
  private readonly now: () => number;

  constructor(
    private readonly opts: DetectorOptions,
    private readonly emit: (e: HotkeyEvent) => void,
  ) {
    this.now = opts.now ?? Date.now;
  }

  get isActive(): boolean {
    return this.active;
  }

  keyDown(code: number): void {
    const { codes } = this.opts;
    const isRepeat = this.held.has(code);
    this.held.add(code);
    if (isRepeat) return;

    if (code === codes.escape) {
      const t = this.now();
      if (t - this.lastEscapeAt <= this.opts.escapeTwiceWindowMs) {
        this.lastEscapeAt = -Infinity;
        this.emit('escapeTwice');
      } else {
        this.lastEscapeAt = t;
      }
    }

    if (this.active) {
      if (!this.isPttKey(code) && !codes.ignorable.includes(code) && !this.cancelled) {
        this.cancelled = true;
        this.emit('cancel');
      }
      return;
    }

    if (this.firstHeld() && this.secondHeld() && this.onlyPttKeysHeld()) {
      this.active = true;
      this.cancelled = false;
      this.downAt = this.now();
      this.emit('down');
    }
  }

  keyUp(code: number): void {
    this.held.delete(code);
    if (!this.active) return;
    if (this.firstHeld() && this.secondHeld()) return;

    this.active = false;
    if (this.cancelled) return;
    if (this.now() - this.downAt < this.opts.minHoldMs) {
      this.emit('cancel');
    } else {
      this.emit('up');
    }
  }

  /** Forget held keys, e.g. after the hook restarts and may have missed key-ups. */
  reset(): void {
    this.held.clear();
    if (this.active && !this.cancelled) this.emit('cancel');
    this.active = false;
    this.cancelled = false;
  }

  private isPttKey(code: number): boolean {
    return this.opts.codes.first.includes(code) || this.opts.codes.second.includes(code);
  }

  private firstHeld(): boolean {
    return this.opts.codes.first.some((c) => this.held.has(c));
  }

  private secondHeld(): boolean {
    return this.opts.codes.second.some((c) => this.held.has(c));
  }

  private onlyPttKeysHeld(): boolean {
    for (const c of this.held) {
      if (!this.isPttKey(c) && !this.opts.codes.ignorable.includes(c)) return false;
    }
    return true;
  }
}
