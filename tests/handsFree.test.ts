import { describe, expect, it } from 'vitest';
import { HandsFree, type HandsFreeTarget } from '../src/main/voice/handsFree';
import type { ListenCallbacks, ListenSession, SttCallbacks, SttClient, SttSession } from '../src/main/voice/stt/types';

class FakeListenStt implements SttClient {
  readonly name = 'fake';
  sessions: Array<{ cb: ListenCallbacks; audio: Buffer[]; closed: boolean }> = [];
  start(): SttSession {
    throw new Error('not used');
  }
  listen(cb: ListenCallbacks): ListenSession {
    const s = { cb, audio: [] as Buffer[], closed: false };
    this.sessions.push(s);
    return { pushAudio: (b) => void s.audio.push(b), close: () => void (s.closed = true) };
  }
  get last() {
    return this.sessions[this.sessions.length - 1]!;
  }
}

function setup() {
  const stt = new FakeListenStt();
  const events: string[] = [];
  const sessions: SttSession[] = [];
  const partials: string[] = [];
  const target: HandsFreeTarget = {
    voiceStart: (startStt) => {
      events.push('start');
      const cb: SttCallbacks = { onPartial: (t) => partials.push(t), onError: () => undefined };
      sessions.push(startStt(cb));
    },
    voiceEnd: () => events.push('end'),
    voiceCancel: () => events.push('cancel'),
  };
  const timers: Array<{ fn: () => void; ms: number; id: number }> = [];
  let nextId = 0;
  let now = 0;
  const notices: string[] = [];
  const autoOff: string[] = [];
  const mic: string[] = [];
  const hf = new HandsFree({
    stt,
    target,
    micStart: () => mic.push('on'),
    micStop: () => mic.push('off'),
    notice: (t) => notices.push(t),
    onAutoOff: (r) => autoOff.push(r),
    idleOffMs: 600_000,
    echoTailMs: 400,
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { fn, ms, id: nextId++ };
      timers.push(t);
      return t.id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const fire = (ms: number) => {
    const t = timers.find((x) => x.ms === ms);
    if (!t) throw new Error(`no ${ms} ms timer`);
    timers.splice(timers.indexOf(t), 1);
    t.fn();
  };
  return { hf, stt, events, sessions, partials, notices, autoOff, mic, fire, advance: (ms: number) => (now += ms) };
}

describe('HandsFree', () => {
  it('turns the mic on and opens one listening session', () => {
    const { hf, stt, mic, notices } = setup();
    hf.start();
    expect(hf.active).toBe(true);
    expect(mic).toEqual(['on']);
    expect(stt.sessions).toHaveLength(1);
    expect(notices[0]).toMatch(/Just start talking/);
  });

  it('starting and stopping to talk drive a turn, with its words', async () => {
    const { hf, stt, events, sessions, partials } = setup();
    hf.start();
    stt.last.cb.onTurnStart();
    stt.last.cb.onUpdate('what is');
    stt.last.cb.onUpdate('what is the weather');
    stt.last.cb.onTurnEnd('What is the weather?');
    expect(events).toEqual(['start', 'end']);
    expect(partials).toEqual(['what is', 'what is the weather']);
    await expect(sessions[0]!.finish()).resolves.toBe('What is the weather?');
  });

  it('a turn with no words is cancelled, not answered', async () => {
    const { hf, stt, events, sessions } = setup();
    hf.start();
    stt.last.cb.onTurnStart();
    stt.last.cb.onTurnEnd('  ');
    expect(events).toEqual(['start', 'cancel']);
    await expect(sessions[0]!.finish()).resolves.toBe('');
  });

  it('sends silence instead of the mic while the buddy talks, and briefly after', () => {
    const { hf, stt, advance } = setup();
    hf.start();
    const voice = Buffer.alloc(4, 7);
    hf.push(voice);
    hf.setPlaying(true);
    hf.push(voice);
    hf.setPlaying(false);
    advance(300);
    hf.push(voice);
    advance(200);
    hf.push(voice);
    const sent = stt.last.audio.map((b) => b[0]);
    expect(sent).toEqual([7, 0, 0, 7]);
    expect(stt.last.audio.every((b) => b.length === 4)).toBe(true);
  });

  it('turns itself off after a quiet spell', () => {
    const { hf, stt, autoOff, mic, notices, fire } = setup();
    hf.start();
    fire(600_000);
    expect(hf.active).toBe(false);
    expect(stt.last.closed).toBe(true);
    expect(mic).toEqual(['on', 'off']);
    expect(autoOff[0]).toMatch(/10 minutes/);
    expect(notices.at(-1)).toMatch(/Hands-free is off/);
  });

  it('reconnects when the connection drops, then gives up', () => {
    const { hf, stt, autoOff, fire } = setup();
    hf.start();
    stt.last.cb.onClosed(new Error('dropped'));
    fire(1000);
    expect(stt.sessions).toHaveLength(2);
    stt.last.cb.onClosed(new Error('dropped'));
    fire(2000);
    stt.last.cb.onClosed(new Error('dropped'));
    fire(3000);
    expect(stt.sessions).toHaveLength(4);
    stt.last.cb.onClosed(new Error('dropped again'));
    expect(hf.active).toBe(false);
    expect(autoOff[0]).toBe('dropped again');
  });

  it('stopping mid-turn cancels that turn', () => {
    const { hf, stt, events } = setup();
    hf.start();
    stt.last.cb.onTurnStart();
    hf.stop();
    expect(events).toEqual(['start', 'cancel']);
    expect(stt.last.closed).toBe(true);
  });

  it('ignores audio and events once off', () => {
    const { hf, stt, events } = setup();
    hf.start();
    const first = stt.last;
    hf.stop();
    hf.push(Buffer.alloc(4));
    first.cb.onTurnStart();
    expect(first.audio).toHaveLength(0);
    expect(events).toEqual([]);
  });
});
