import { describe, expect, it } from 'vitest';
import { ChatHistory } from '../src/main/agent/history';
import type { StreamOptions, StreamResult } from '../src/main/agent/claudeClient';
import { Orchestrator, type LlmPort, type UiPort } from '../src/main/orchestrator';
import type { ScreenPort, ScreenShot } from '../src/main/screen/types';
import type { TimingRecord } from '../src/main/timings';
import type { SttCallbacks, SttClient, SttSession } from '../src/main/voice/stt/types';
import type { SpeakOptions, TtsClient } from '../src/main/voice/tts/types';
import type { BuddyState } from '../src/shared/ipc';

const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 10) => {
  for (let i = 0; i < n; i++) await tick();
};

class FakeStt implements SttClient {
  readonly name = 'fake-stt';
  transcript = 'What is 12 times 9?';
  frames = 0;
  cancelled = 0;
  cb: SttCallbacks | undefined;
  start(cb: SttCallbacks): SttSession {
    this.cb = cb;
    return {
      pushAudio: () => void this.frames++,
      finish: async () => this.transcript,
      cancel: () => void this.cancelled++,
    };
  }
}

class FakeTts implements TtsClient {
  readonly name = 'fake-tts';
  sentences: string[] = [];
  prepared = 0;
  aborted = false;
  prepare() {
    this.prepared++;
  }
  async speak(sentences: AsyncIterable<string>, opts: SpeakOptions): Promise<void> {
    opts.signal.addEventListener('abort', () => (this.aborted = true));
    for await (const s of sentences) {
      if (opts.signal.aborted) return;
      this.sentences.push(s);
      opts.onSentenceAudio?.(s);
      opts.onAudio({ sampleRate: 24000, pcm: Buffer.alloc(4) });
    }
  }
}

class FakeLlm implements LlmPort {
  readonly model = 'fake-model';
  deltas = ['12 times 9 ', 'is 108. ', 'Anything else?'];
  /** When set, the stream waits for this before finishing. */
  hold: Promise<void> | undefined;
  calls: StreamOptions[] = [];
  error: unknown;
  warm() {}
  describeError() {
    return 'Claude had a problem.';
  }
  async stream(opts: StreamOptions): Promise<StreamResult> {
    this.calls.push(opts);
    if (this.error) throw this.error;
    for (const d of this.deltas) {
      if (opts.signal.aborted) throw new Error('aborted');
      opts.onText(d);
      await tick();
    }
    if (this.hold) await this.hold;
    if (opts.signal.aborted) throw new Error('aborted');
    return { stopReason: 'end_turn', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 };
  }
}

class FakeScreen implements ScreenPort {
  allowed = true;
  captures = 0;
  fail = false;
  available() {
    return this.allowed;
  }
  async capture(): Promise<ScreenShot> {
    this.captures++;
    if (this.fail) throw new Error('capture broke');
    // A 1920x1080 display at x=100, captured at 1280x720.
    return {
      data: Buffer.from('png'),
      mediaType: 'image/png',
      width: 1280,
      height: 720,
      displayId: 1,
      bounds: { x: 100, y: 0, width: 1920, height: 1080 },
      scale: 1280 / 1920,
      cursor: { x: 5, y: 6 },
      captureMs: 42,
    };
  }
}

function setup(withScreen = false) {
  const screen = new FakeScreen();
  const stt = new FakeStt();
  const tts = new FakeTts();
  const llm = new FakeLlm();
  const states: BuddyState[] = [];
  const log: string[] = [];
  const timings: TimingRecord[] = [];
  const ui: UiPort = {
    setState: (s) => states.push(s),
    micStart: (id) => log.push(`micStart:${id}`),
    micStop: () => log.push('micStop'),
    playAudio: (id) => log.push(`play:${id}`),
    endAudio: (id) => log.push(`end:${id}`),
    stopAudio: () => log.push('stopAudio'),
    pointAt: (p, label) => log.push(`point:${Math.round(p.x)},${Math.round(p.y)}:${label}`),
    clearPoints: () => log.push('clearPoints'),
  };
  let now = 0;
  const history = new ChatHistory(10);
  const o = new Orchestrator({
    stt,
    pickTts: () => tts,
    llm,
    ui,
    history,
    timings: { write: (r) => timings.push(r) },
    ...(withScreen ? { screen } : {}),
    maxWords: 12,
    now: () => (now += 10),
  });
  return { o, stt, tts, llm, states, log, timings, history, screen };
}

describe('Orchestrator', () => {
  it('runs a full turn: listen, transcribe, answer, speak, finish', async () => {
    const { o, stt, tts, llm, log, timings, history } = setup();
    o.hotkeyDown();
    expect(o.mode).toBe('listening');
    expect(tts.prepared).toBe(1);
    o.micFrame(Buffer.alloc(2560));
    o.hotkeyUp();
    expect(log).toContain('micStop');
    await flush();

    expect(llm.calls[0]?.user).toBe('What is 12 times 9?');
    expect(tts.sentences).toEqual(['12 times 9 is 108.', 'Anything else?']);
    expect(stt.frames).toBe(1);
    expect(log).toContain('end:1');
    expect(o.mode).toBe('speaking');

    o.audioStarted(1);
    o.audioFinished(1);
    expect(o.mode).toBe('idle');
    expect(timings).toHaveLength(1);
    expect(timings[0]?.outcome).toBe('ok');
    expect(timings[0]?.ms.releaseToFirstSound).toBeGreaterThan(0);
    expect(timings[0]?.tokens?.input).toBe(10);
    expect(history.messages()[1]?.content).toBe('12 times 9 is 108. Anything else?');
  });

  it('sends earlier turns as history', async () => {
    const { o, llm } = setup();
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    o.audioFinished(1);
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(llm.calls[1]?.history).toHaveLength(2);
  });

  it('barge-in: pressing the hotkey while speaking stops audio and starts listening', async () => {
    const { o, tts, llm, log, timings, history } = setup();
    let release!: () => void;
    llm.hold = new Promise((r) => (release = r));
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(o.mode).toBe('speaking');

    o.hotkeyDown();
    expect(log.filter((l) => l === 'stopAudio')).toHaveLength(1);
    expect(tts.aborted).toBe(true);
    expect(o.mode).toBe('listening');
    expect(timings[0]?.outcome).toBe('interrupted');
    expect(timings[0]?.ms.bargeInToStop).toBeDefined();
    // History keeps only what was actually spoken.
    expect(history.messages()[1]?.content).toBe('12 times 9 is 108. …');
    release();
    await flush();
    // The cancelled turn must not finish or play anything more.
    expect(log.filter((l) => l === 'end:1')).toHaveLength(0);
  });

  it('ignores late events from an old turn', async () => {
    const { o, timings } = setup();
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    o.hotkeyDown(); // interrupts turn 1
    o.audioFinished(1);
    expect(o.mode).toBe('listening');
    expect(timings).toHaveLength(1);
  });

  it('a short tap cancels without calling Claude', async () => {
    const { o, stt, llm, timings } = setup();
    o.hotkeyDown();
    o.hotkeyCancel();
    await flush();
    expect(o.mode).toBe('idle');
    expect(stt.cancelled).toBe(1);
    expect(llm.calls).toHaveLength(0);
    expect(timings[0]?.outcome).toBe('cancelled');
  });

  it('says it did not catch that when the transcript is empty', async () => {
    const { o, stt, llm, states, timings } = setup();
    stt.transcript = '   ';
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(llm.calls).toHaveLength(0);
    expect(states.at(-1)).toMatchObject({ mode: 'error', caption: "I didn't catch that." });
    expect(timings[0]?.outcome).toBe('empty');
  });

  it('speaks a short explanation when Claude fails', async () => {
    const { o, tts, llm, timings } = setup();
    llm.error = new Error('401');
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(tts.sentences).toEqual(['Claude had a problem.']);
    o.audioFinished(1);
    expect(timings[0]?.outcome).toBe('error');
    expect(timings[0]?.error).toContain('llm');
  });

  it('Escape twice stops everything', async () => {
    const { o, llm, log, states } = setup();
    llm.hold = new Promise(() => undefined);
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    o.stopAll();
    expect(o.mode).toBe('idle');
    expect(log).toContain('stopAudio');
    expect(states.at(-1)).toMatchObject({ mode: 'idle', caption: 'Stopped.' });
  });

  it('reports a missing STT key without getting stuck', () => {
    const { o, stt, states } = setup();
    stt.start = () => {
      throw new Error('No Deepgram API key.');
    };
    o.hotkeyDown();
    expect(o.mode).toBe('idle');
    expect(states.at(-1)).toMatchObject({ mode: 'error', caption: 'No Deepgram API key.' });
  });
});

describe('Orchestrator in Guide mode', () => {
  it('takes the screenshot on hotkey down and sends it with the question', async () => {
    const { o, screen, llm, timings } = setup(true);
    o.hotkeyDown();
    expect(screen.captures).toBe(1);
    o.hotkeyUp();
    await flush();
    const call = llm.calls[0]!;
    expect(call.image?.mediaType).toBe('image/png');
    expect(call.system).toContain('[POINT:x,y:short label]');
    expect(call.user).toBe('Screenshot: 1280x720 pixels. The mouse pointer is at (5, 6).\nThe user said: What is 12 times 9?');
    o.audioFinished(1);
    expect(timings[0]?.mode).toBe('guide');
    expect(timings[0]?.screen).toMatchObject({ width: 1280, height: 720, captureMs: 42 });
    expect(timings[0]?.ms.pressToScreenshot).toBeDefined();
  });

  it('flies to each point when its sentence starts playing, mapped to screen coordinates', async () => {
    const { o, llm, tts, log } = setup(true);
    llm.deltas = [
      'Open System Settings. [POINT:640,',
      '360:Settings] Then click Wallpaper',
      '. [POINT:0,0:Wallpaper] Done.',
    ];
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(tts.sentences).toEqual(['Open System Settings.', 'Then click Wallpaper.', 'Done.']);
    const points = log.filter((l) => l.startsWith('point:'));
    // (640, 360) in the screenshot is the centre of the display: x 100 + 960, y 540.
    expect(points).toEqual(['point:1060,540:Settings', 'point:100,0:Wallpaper']);
    // Sentence 1 was already playing when its tag finished streaming, so that
    // point shows at once. The Wallpaper tag arrived before sentence 2 played,
    // so it waits for sentence 2's audio and shows just before it.
    const order = log.filter((l) => l.startsWith('point:') || l.startsWith('play:'));
    expect(order).toEqual(['play:1', 'point:1060,540:Settings', 'point:100,0:Wallpaper', 'play:1', 'play:1']);
    o.audioFinished(1);
  });

  it('attaches a tag inside a sentence to that sentence', async () => {
    const { o, llm, log } = setup(true);
    llm.deltas = ['Click the Save button [POINT:10,10:Save] at the top.'];
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    const order = log.filter((l) => l.startsWith('point:') || l.startsWith('play:'));
    // Shown as the sentence's audio starts.
    expect(order).toEqual(['point:115,15:Save', 'play:1']);
  });

  it('caps points at three and ignores points off the screenshot', async () => {
    const { o, llm, log, timings } = setup(true);
    llm.deltas = ['A. [POINT:1,1:a] B. [POINT:9999,1:far] C. [POINT:2,2:c] D. [POINT:3,3:d] E. [POINT:4,4:e]'];
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(log.filter((l) => l.startsWith('point:')).map((l) => l.split(':').at(-1))).toEqual(['a', 'c', 'd']);
    o.audioFinished(1);
    expect(timings[0]?.points).toBe(3);
  });

  it('never speaks the tags', async () => {
    const { o, llm, tts, history } = setup(true);
    llm.deltas = ['Here it is. [POINT:1,1:Dock]'];
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(tts.sentences).toEqual(['Here it is.']);
    o.audioFinished(1);
    expect(history.messages()[1]?.content).toBe('Here it is.');
  });

  it('answers by voice only when Screen Recording is not allowed', async () => {
    const { o, screen, llm, timings } = setup(true);
    screen.allowed = false;
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(screen.captures).toBe(0);
    expect(llm.calls[0]?.image).toBeUndefined();
    expect(llm.calls[0]?.system).toContain('You cannot see the screen');
    o.audioFinished(1);
    expect(timings[0]?.mode).toBe('chat');
  });

  it('still answers if the capture fails', async () => {
    const { o, screen, llm, timings } = setup(true);
    screen.fail = true;
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(llm.calls[0]?.image).toBeUndefined();
    o.audioFinished(1);
    expect(timings[0]?.outcome).toBe('ok');
    expect(timings[0]?.error).toContain('screen');
  });

  it('clears old points when a new question starts', () => {
    const { o, log } = setup(true);
    o.hotkeyDown();
    expect(log[0]).toBe('clearPoints');
  });
});
