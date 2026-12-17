import { describe, expect, it } from 'vitest';
import { PushToTalkDetector, type HotkeyEvent } from '../src/main/hotkeys/detector';

const CTRL = 29;
const CTRL_R = 3613;
const ALT = 56;
const ESC = 1;
const SHIFT = 42;
const T = 20;

function setup(minHoldMs = 150) {
  let now = 0;
  const events: HotkeyEvent[] = [];
  const d = new PushToTalkDetector(
    {
      codes: { first: [CTRL, CTRL_R], second: [ALT], escape: ESC, ignorable: [SHIFT] },
      minHoldMs,
      escapeTwiceWindowMs: 1000,
      now: () => now,
    },
    (e) => events.push(e),
  );
  return { d, events, advance: (ms: number) => (now += ms) };
}

describe('PushToTalkDetector', () => {
  it('fires down when both keys are held and up on release', () => {
    const { d, events, advance } = setup();
    d.keyDown(CTRL);
    expect(events).toEqual([]);
    d.keyDown(ALT);
    expect(events).toEqual(['down']);
    advance(400);
    d.keyUp(ALT);
    expect(events).toEqual(['down', 'up']);
  });

  it('works in either order and with right Control', () => {
    const { d, events, advance } = setup();
    d.keyDown(ALT);
    d.keyDown(CTRL_R);
    advance(200);
    d.keyUp(CTRL_R);
    expect(events).toEqual(['down', 'up']);
  });

  it('ignores key repeat while held', () => {
    const { d, events, advance } = setup();
    d.keyDown(CTRL);
    d.keyDown(ALT);
    d.keyDown(ALT);
    d.keyDown(CTRL);
    advance(200);
    d.keyUp(CTRL);
    expect(events).toEqual(['down', 'up']);
  });

  it('cancels a tap shorter than minHoldMs', () => {
    const { d, events, advance } = setup(150);
    d.keyDown(CTRL);
    d.keyDown(ALT);
    advance(50);
    d.keyUp(CTRL);
    expect(events).toEqual(['down', 'cancel']);
  });

  it('cancels when another key is pressed (a shortcut like Ctrl+Alt+T)', () => {
    const { d, events, advance } = setup();
    d.keyDown(CTRL);
    d.keyDown(ALT);
    d.keyDown(T);
    advance(500);
    d.keyUp(T);
    d.keyUp(ALT);
    d.keyUp(CTRL);
    expect(events).toEqual(['down', 'cancel']);
  });

  it('does not start if another key was already held', () => {
    const { d, events } = setup();
    d.keyDown(T);
    d.keyDown(CTRL);
    d.keyDown(ALT);
    expect(events).toEqual([]);
  });

  it('allows Shift during the hold', () => {
    const { d, events, advance } = setup();
    d.keyDown(CTRL);
    d.keyDown(ALT);
    d.keyDown(SHIFT);
    advance(300);
    d.keyUp(ALT);
    expect(events).toEqual(['down', 'up']);
  });

  it('detects Escape twice within the window', () => {
    const { d, events, advance } = setup();
    d.keyDown(ESC);
    d.keyUp(ESC);
    advance(400);
    d.keyDown(ESC);
    d.keyUp(ESC);
    expect(events).toEqual(['escapeTwice']);
  });

  it('does not treat slow Escapes as a double press', () => {
    const { d, events, advance } = setup();
    d.keyDown(ESC);
    d.keyUp(ESC);
    advance(1500);
    d.keyDown(ESC);
    d.keyUp(ESC);
    expect(events).toEqual([]);
  });

  it('reset cancels an active hold', () => {
    const { d, events } = setup();
    d.keyDown(CTRL);
    d.keyDown(ALT);
    d.reset();
    expect(events).toEqual(['down', 'cancel']);
    expect(d.isActive).toBe(false);
  });
});

describe('PushToTalkDetector with other keys (M6)', () => {
  it('works with any two modifiers, e.g. Option + Shift', () => {
    const OPT = 56;
    const SHIFT_L = 42;
    const events: string[] = [];
    let now = 0;
    const d = new PushToTalkDetector(
      { codes: { first: [OPT], second: [SHIFT_L], escape: 1, ignorable: [] }, minHoldMs: 100, escapeTwiceWindowMs: 1000, now: () => now },
      (e) => events.push(e),
    );
    d.keyDown(OPT);
    d.keyDown(SHIFT_L);
    expect(events).toEqual(['down']);
    now += 500;
    d.keyUp(SHIFT_L);
    expect(events).toEqual(['down', 'up']);
  });
});
