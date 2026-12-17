// Performs the computer toolset's input actions on the real machine.
// Coordinates here are global logical points (the agent maps them from
// screenshot pixels first). The low-level calls go through InputDriver so the
// executor is unit tested with a fake, and the library can be swapped.
//
// It records where it last put the mouse and when it was last injecting input,
// so the takeover detector can tell the user's input from ours.

import type { Point } from '../screen/types';
import { parseKeyCombo, parseModifiers, type RobotModifier } from './keys';

export type MouseButton = 'left' | 'right' | 'middle';

/** The few primitives we need from an input library (robotjs today). */
export interface InputDriver {
  moveMouse(x: number, y: number): void;
  mouseClick(button: MouseButton, double: boolean): void;
  mouseToggle(state: 'down' | 'up', button: MouseButton): void;
  /** Positive dy scrolls up, positive dx scrolls right, in driver units. */
  scroll(dx: number, dy: number): void;
  keyTap(key: string, modifiers: RobotModifier[]): void;
  keyToggle(key: string, state: 'down' | 'up', modifiers: RobotModifier[]): void;
  typeString(text: string): void;
  getMousePos(): Point;
}

export interface ExecutorOptions {
  /** Mouse glide time so you can see where it goes; 0 jumps. */
  glideMs: number;
  /** Characters typed per chunk; stop is checked between chunks. */
  typeChunk: number;
  /** Driver scroll units per wheel click. */
  scrollUnitsPerClick: number;
  /** Longest wait or key hold we allow, seconds. */
  maxWaitS: number;
}

export type ExecAction =
  | { kind: 'click'; button: MouseButton; count: 1 | 2 | 3; at?: Point; modifiers?: string | null }
  | { kind: 'move'; at: Point }
  | { kind: 'drag'; from: Point; to: Point; modifiers?: string | null }
  | { kind: 'mouseDown' }
  | { kind: 'mouseUp' }
  | { kind: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; amount: number; at?: Point; modifiers?: string | null }
  | { kind: 'type'; text: string }
  | { kind: 'key'; text: string; repeat: number }
  | { kind: 'holdKey'; text: string; seconds: number }
  | { kind: 'wait'; seconds: number };

export class InputExecutor {
  private injecting = 0;
  private lastInjectEnd = 0;
  private agentPos: Point | undefined;

  constructor(
    private readonly driver: InputDriver,
    private readonly opts: ExecutorOptions,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** True while an action is running. */
  get busy(): boolean {
    return this.injecting > 0;
  }

  /** Milliseconds since the last action finished (0 while one runs). */
  get msSinceInput(): number {
    return this.busy ? 0 : this.now() - this.lastInjectEnd;
  }

  /** Where the agent last left the mouse, if it has moved it. */
  get lastAgentPosition(): Point | undefined {
    return this.agentPos;
  }

  cursor(): Point {
    return this.driver.getMousePos();
  }

  /** Forget the last position (for example after the user takes over). */
  resetAgentPosition(): void {
    this.agentPos = undefined;
  }

  async run(a: ExecAction, signal: AbortSignal): Promise<string> {
    this.injecting++;
    try {
      return await this.perform(a, signal);
    } finally {
      this.injecting--;
      this.lastInjectEnd = this.now();
    }
  }

  private async perform(a: ExecAction, signal: AbortSignal): Promise<string> {
    const d = this.driver;
    switch (a.kind) {
      case 'move':
        await this.glide(a.at, signal);
        return 'Moved the mouse.';
      case 'click': {
        const mods = parseModifiers(a.modifiers);
        if (a.at) await this.glide(a.at, signal);
        this.recordPos();
        await this.withModifiers(mods, async () => {
          if (a.count === 2) d.mouseClick(a.button, true);
          else if (a.count === 3) {
            d.mouseClick(a.button, true);
            await sleep(30, signal);
            d.mouseClick(a.button, false);
          } else d.mouseClick(a.button, false);
        });
        return a.count === 1 ? 'Clicked.' : a.count === 2 ? 'Double-clicked.' : 'Triple-clicked.';
      }
      case 'drag': {
        const mods = parseModifiers(a.modifiers);
        await this.glide(a.from, signal);
        await this.withModifiers(mods, async () => {
          d.mouseToggle('down', 'left');
          try {
            await sleep(40, signal);
            await this.glide(a.to, signal, true);
            await sleep(40, signal);
          } finally {
            d.mouseToggle('up', 'left');
          }
        });
        return 'Dragged.';
      }
      case 'mouseDown':
        this.recordPos();
        d.mouseToggle('down', 'left');
        return 'Left mouse button pressed.';
      case 'mouseUp':
        this.recordPos();
        d.mouseToggle('up', 'left');
        return 'Left mouse button released.';
      case 'scroll': {
        const mods = parseModifiers(a.modifiers);
        if (a.at) await this.glide(a.at, signal);
        this.recordPos();
        const clicks = Math.max(1, Math.min(50, Math.round(a.amount)));
        const unit = this.opts.scrollUnitsPerClick;
        await this.withModifiers(mods, async () => {
          for (let i = 0; i < clicks; i++) {
            checkAbort(signal);
            const dy = a.direction === 'up' ? unit : a.direction === 'down' ? -unit : 0;
            const dx = a.direction === 'right' ? unit : a.direction === 'left' ? -unit : 0;
            d.scroll(dx, dy);
            await sleep(12, signal);
          }
        });
        return `Scrolled ${a.direction}.`;
      }
      case 'type': {
        // A typed new line or tab is sent as a character, which apps ignore
        // (an address bar never goes), so press the real key for those.
        for (const part of a.text.replace(/\r\n?/g, '\n').split(/([\n\t])/)) {
          if (part === '\n' || part === '\t') {
            checkAbort(signal);
            d.keyTap(part === '\n' ? 'enter' : 'tab', []);
            await sleep(8, signal);
            continue;
          }
          const chars = [...part];
          for (let i = 0; i < chars.length; i += this.opts.typeChunk) {
            checkAbort(signal);
            d.typeString(chars.slice(i, i + this.opts.typeChunk).join(''));
            await sleep(8, signal);
          }
        }
        return 'Typed.';
      }
      case 'key': {
        const combo = parseKeyCombo(a.text);
        const n = Math.max(1, Math.min(100, Math.round(a.repeat)));
        for (let i = 0; i < n; i++) {
          checkAbort(signal);
          d.keyTap(combo.key, combo.modifiers);
          if (n > 1) await sleep(25, signal);
        }
        return `Pressed ${a.text}.`;
      }
      case 'holdKey': {
        const combo = parseKeyCombo(a.text);
        const seconds = Math.min(this.opts.maxWaitS, Math.max(0, a.seconds));
        d.keyToggle(combo.key, 'down', combo.modifiers);
        try {
          await sleep(seconds * 1000, signal);
        } finally {
          d.keyToggle(combo.key, 'up', combo.modifiers);
        }
        return `Held ${a.text} for ${seconds}s.`;
      }
      case 'wait': {
        const seconds = Math.min(this.opts.maxWaitS, Math.max(0, a.seconds));
        await sleep(seconds * 1000, signal);
        return `Waited ${seconds}s.`;
      }
    }
  }

  /** Smooth, quick mouse movement so the user can follow it. */
  private async glide(to: Point, signal: AbortSignal, holding = false): Promise<void> {
    const from = this.driver.getMousePos();
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const ms = this.opts.glideMs;
    const steps = ms > 0 && dist > 4 ? Math.max(4, Math.round(ms / 12)) : 0;
    for (let i = 1; i <= steps; i++) {
      checkAbort(signal);
      const t = easeOut(i / steps);
      this.driver.moveMouse(Math.round(from.x + (to.x - from.x) * t), Math.round(from.y + (to.y - from.y) * t));
      this.agentPos = this.driver.getMousePos();
      await sleep(ms / steps, signal);
    }
    this.driver.moveMouse(Math.round(to.x), Math.round(to.y));
    // Drags need a beat on the target before the button goes up.
    if (holding) await sleep(10, signal);
    this.recordPos();
  }

  private recordPos(): void {
    this.agentPos = this.driver.getMousePos();
  }

  private async withModifiers(mods: RobotModifier[], fn: () => Promise<void>): Promise<void> {
    for (const m of mods) this.driver.keyToggle(m, 'down', []);
    try {
      await fn();
    } finally {
      for (const m of [...mods].reverse()) this.driver.keyToggle(m, 'up', []);
    }
  }
}

function easeOut(t: number): number {
  return 1 - (1 - t) ** 2;
}

function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('Stopped by the user.');
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  checkAbort(signal);
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Stopped by the user.'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
