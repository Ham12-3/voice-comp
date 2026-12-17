import { describe, expect, it } from 'vitest';
import { InputExecutor, type InputDriver, type MouseButton } from '../src/main/control/executor';
import { parseKeyCombo, parseModifiers } from '../src/main/control/keys';
import { TakeoverDetector, type TakeoverSource } from '../src/main/control/takeoverDetector';
import type { Point } from '../src/main/screen/types';

describe('key names', () => {
  it('maps xdotool-style names to robotjs keys', () => {
    expect(parseKeyCombo('Return')).toEqual({ key: 'enter', modifiers: [] });
    expect(parseKeyCombo('BackSpace')).toEqual({ key: 'backspace', modifiers: [] });
    expect(parseKeyCombo('Page_Down')).toEqual({ key: 'pagedown', modifiers: [] });
    expect(parseKeyCombo('F5')).toEqual({ key: 'f5', modifiers: [] });
    expect(parseKeyCombo('KP_7')).toEqual({ key: 'numpad_7', modifiers: [] });
  });

  it('maps super to Command and keeps combos in order', () => {
    expect(parseKeyCombo('super+space')).toEqual({ key: 'space', modifiers: ['command'] });
    expect(parseKeyCombo('ctrl+shift+Tab')).toEqual({ key: 'tab', modifiers: ['control', 'shift'] });
    expect(parseKeyCombo('cmd+N')).toEqual({ key: 'n', modifiers: ['command'] });
    expect(parseKeyCombo('alt+F4')).toEqual({ key: 'f4', modifiers: ['alt'] });
  });

  it('handles a lone modifier and a literal plus', () => {
    expect(parseKeyCombo('shift')).toEqual({ key: 'shift', modifiers: [] });
    expect(parseKeyCombo('ctrl+plus')).toEqual({ key: '+', modifiers: ['control'] });
    expect(parseKeyCombo('ctrl++')).toEqual({ key: '+', modifiers: ['control'] });
  });

  it('rejects unknown keys and modifiers with a clear message', () => {
    expect(() => parseKeyCombo('hyper+x')).toThrow(/Unknown modifier "hyper"/);
    expect(() => parseKeyCombo('Banana')).toThrow(/Unknown key "Banana"/);
    expect(parseModifiers('')).toEqual([]);
    expect(parseModifiers('ctrl+ctrl+shift')).toEqual(['control', 'shift']);
  });
});

class FakeDriver implements InputDriver {
  pos: Point = { x: 0, y: 0 };
  calls: string[] = [];
  typed = '';
  moveMouse(x: number, y: number) {
    this.pos = { x, y };
  }
  mouseClick(button: MouseButton, double: boolean) {
    this.calls.push(`click:${button}${double ? ':double' : ''}@${this.pos.x},${this.pos.y}`);
  }
  mouseToggle(state: 'down' | 'up', button: MouseButton) {
    this.calls.push(`mouse${state}:${button}@${this.pos.x},${this.pos.y}`);
  }
  scroll(dx: number, dy: number) {
    this.calls.push(`scroll:${dx},${dy}`);
  }
  keyTap(key: string, mods: string[]) {
    this.calls.push(`tap:${[...mods, key].join('+')}`);
  }
  keyToggle(key: string, state: 'down' | 'up', mods: string[]) {
    this.calls.push(`key${state}:${[...mods, key].join('+')}`);
  }
  typeString(text: string) {
    this.typed += text;
    this.calls.push(`type:${text}`);
  }
  getMousePos() {
    return { ...this.pos };
  }
}

const opts = { glideMs: 0, typeChunk: 4, scrollUnitsPerClick: 60, maxWaitS: 10 };
const live = () => new AbortController().signal;

describe('InputExecutor', () => {
  it('moves then clicks, holding modifiers around the click', async () => {
    const d = new FakeDriver();
    const ex = new InputExecutor(d, opts);
    await ex.run({ kind: 'click', button: 'left', count: 1, at: { x: 10, y: 20 }, modifiers: 'shift' }, live());
    expect(d.calls).toEqual(['keydown:shift', 'click:left@10,20', 'keyup:shift']);
    expect(ex.lastAgentPosition).toEqual({ x: 10, y: 20 });
  });

  it('does double and triple clicks', async () => {
    const d = new FakeDriver();
    const ex = new InputExecutor(d, opts);
    await ex.run({ kind: 'click', button: 'left', count: 2 }, live());
    await ex.run({ kind: 'click', button: 'left', count: 3 }, live());
    expect(d.calls).toEqual(['click:left:double@0,0', 'click:left:double@0,0', 'click:left@0,0']);
  });

  it('glides in steps when a glide time is set', async () => {
    const d = new FakeDriver();
    const moves: Point[] = [];
    const orig = d.moveMouse.bind(d);
    d.moveMouse = (x, y) => {
      moves.push({ x, y });
      orig(x, y);
    };
    const ex = new InputExecutor(d, { ...opts, glideMs: 48 });
    await ex.run({ kind: 'move', at: { x: 100, y: 0 } }, live());
    expect(moves.length).toBeGreaterThan(3);
    expect(moves.at(-1)).toEqual({ x: 100, y: 0 });
    expect(moves.every((m, i) => i === 0 || m.x >= moves[i - 1]!.x)).toBe(true);
  });

  it('drags with the button held and always releases it', async () => {
    const d = new FakeDriver();
    const ex = new InputExecutor(d, opts);
    await ex.run({ kind: 'drag', from: { x: 1, y: 1 }, to: { x: 50, y: 60 } }, live());
    expect(d.calls).toEqual(['mousedown:left@1,1', 'mouseup:left@50,60']);

    const stop = new AbortController();
    const d2 = new FakeDriver();
    const ex2 = new InputExecutor(d2, opts);
    const p = ex2.run({ kind: 'drag', from: { x: 1, y: 1 }, to: { x: 50, y: 60 } }, stop.signal);
    stop.abort();
    await expect(p).rejects.toThrow(/Stopped/);
    expect(d2.calls.at(-1)).toMatch(/^mouseup:left/);
  });

  it('types in chunks and stops between chunks', async () => {
    const d = new FakeDriver();
    const ex = new InputExecutor(d, opts);
    await ex.run({ kind: 'type', text: 'hello world' }, live());
    expect(d.calls).toEqual(['type:hell', 'type:o wo', 'type:rld']);

    const stop = new AbortController();
    const d2 = new FakeDriver();
    const ex2 = new InputExecutor(d2, opts);
    const p = ex2.run({ kind: 'type', text: 'a long piece of text to type' }, stop.signal);
    stop.abort();
    await expect(p).rejects.toThrow(/Stopped/);
    expect(d2.typed.length).toBeLessThan('a long piece of text to type'.length);
  });

  it('presses Return and Tab for new lines and tabs in typed text', async () => {
    const d = new FakeDriver();
    const ex = new InputExecutor(d, opts);
    await ex.run({ kind: 'type', text: 'reed.co.uk\n' }, live());
    expect(d.calls).toEqual(['type:reed', 'type:.co.', 'type:uk', 'tap:enter']);
    const d2 = new FakeDriver();
    await new InputExecutor(d2, opts).run({ kind: 'type', text: 'a\tb\r\nc' }, live());
    expect(d2.calls).toEqual(['type:a', 'tap:tab', 'type:b', 'tap:enter', 'type:c']);
  });

  it('repeats keys, caps repeats at 100 and maps combos', async () => {
    const d = new FakeDriver();
    const ex = new InputExecutor(d, opts);
    expect(await ex.run({ kind: 'key', text: 'super+n', repeat: 1 }, live())).toBe('Pressed super+n.');
    expect(d.calls).toEqual(['tap:command+n']);
    d.calls = [];
    await ex.run({ kind: 'key', text: 'Down', repeat: 3 }, live());
    expect(d.calls).toEqual(['tap:down', 'tap:down', 'tap:down']);
  });

  it('scrolls the right way: up is positive y, right is positive x', async () => {
    const d = new FakeDriver();
    const ex = new InputExecutor(d, opts);
    await ex.run({ kind: 'scroll', direction: 'down', amount: 2 }, live());
    await ex.run({ kind: 'scroll', direction: 'right', amount: 1 }, live());
    expect(d.calls).toEqual(['scroll:0,-60', 'scroll:0,-60', 'scroll:60,0']);
  });

  it('caps waits and key holds at the configured maximum', async () => {
    const d = new FakeDriver();
    const ex = new InputExecutor(d, { ...opts, maxWaitS: 0.01 });
    expect(await ex.run({ kind: 'wait', seconds: 300 }, live())).toBe('Waited 0.01s.');
    expect(await ex.run({ kind: 'holdKey', text: 'shift', seconds: 60 }, live())).toBe('Held shift for 0.01s.');
    expect(d.calls).toEqual(['keydown:shift', 'keyup:shift']);
  });

  it('reports busy while acting and the time since', async () => {
    let t = 1000;
    const d = new FakeDriver();
    const ex = new InputExecutor(d, { ...opts, maxWaitS: 0.02 }, () => t);
    const p = ex.run({ kind: 'wait', seconds: 1 }, live());
    expect(ex.busy).toBe(true);
    expect(ex.msSinceInput).toBe(0);
    await p;
    expect(ex.busy).toBe(false);
    t += 250;
    expect(ex.msSinceInput).toBe(250);
  });
});

class FakeSource implements TakeoverSource {
  busy = false;
  msSinceInput = 10_000;
  lastAgentPosition: Point | undefined;
  pos: Point = { x: 500, y: 500 };
  cursor() {
    return this.pos;
  }
}

describe('TakeoverDetector', () => {
  const o = { tolerancePx: 12, graceMs: 300, pollMs: 1_000_000 };

  it('fires when the mouse leaves where the agent put it', () => {
    const src = new FakeSource();
    const det = new TakeoverDetector(src, o);
    const fired: string[] = [];
    det.start((why) => fired.push(why));
    src.lastAgentPosition = { x: 100, y: 100 };
    src.pos = { x: 105, y: 104 };
    det.check();
    expect(fired).toEqual([]);
    src.pos = { x: 140, y: 100 };
    det.check();
    expect(fired).toEqual(['mouse']);
    // Fires once, then stops watching.
    det.check();
    expect(fired).toEqual(['mouse']);
    expect(det.watching).toBe(false);
  });

  it('uses the starting position before the agent has moved the mouse', () => {
    const src = new FakeSource();
    const det = new TakeoverDetector(src, o);
    const fired: string[] = [];
    det.start((why) => fired.push(why));
    det.check();
    expect(fired).toEqual([]);
    src.pos = { x: 600, y: 500 };
    det.check();
    expect(fired).toEqual(['mouse']);
  });

  it('ignores movement and keys while the agent acts or just after', () => {
    const src = new FakeSource();
    const det = new TakeoverDetector(src, o);
    const fired: string[] = [];
    det.start((why) => fired.push(why));
    src.busy = true;
    src.pos = { x: 0, y: 0 };
    det.check();
    det.keyPressed();
    src.busy = false;
    src.msSinceInput = 100;
    det.keyPressed();
    expect(fired).toEqual([]);
    src.msSinceInput = 1000;
    det.keyPressed();
    expect(fired).toEqual(['keyboard']);
  });

  it('does nothing when not watching', () => {
    const src = new FakeSource();
    const det = new TakeoverDetector(src, o);
    det.keyPressed();
    det.check();
    expect(det.watching).toBe(false);
  });
});
