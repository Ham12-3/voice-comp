import { describe, expect, it } from 'vitest';
import { ChatHistory } from '../src/main/agent/history';
import type { StreamOptions, StreamResult } from '../src/main/agent/claudeClient';
import type Anthropic from '@anthropic-ai/sdk';
import type { AgentStepResult } from '../src/main/agent/claudeClient';
import { DoTask, type DoLlm } from '../src/main/agent/doMode';
import type { ModeSetting } from '../src/main/agent/router';
import type { ExecAction } from '../src/main/control/executor';
import { Orchestrator, type DoPort, type LlmPort, type UiPort } from '../src/main/orchestrator';
import type { ScreenPort, ScreenSet, ScreenShot } from '../src/main/screen/types';
import type { TimingRecord } from '../src/main/timings';
import type { SttCallbacks, SttClient, SttSession } from '../src/main/voice/stt/types';
import type { SpeakOptions, TtsClient } from '../src/main/voice/tts/types';
import type { BuddyState, HistoryEntry } from '../src/shared/ipc';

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
  capturesAll = 0;
  fail = false;
  /** Two screens: this one (screen 1, pointer) and one to its right (screen 2). */
  async captureAll(): Promise<ScreenSet> {
    this.capturesAll++;
    const one = { ...(await this.capture()), screen: 1 };
    this.captures--;
    const two: ScreenShot = {
      ...one,
      data: Buffer.from('png2'),
      displayId: 2,
      bounds: { x: 2020, y: 0, width: 1920, height: 1080 },
      screen: 2,
    };
    delete two.cursor;
    return {
      shots: [one, two],
      pointer: 0,
      screens: [
        { number: 1, displayId: 1, bounds: one.bounds },
        { number: 2, displayId: 2, bounds: two.bounds },
      ],
    };
  }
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

function setup(withScreen = false, agent?: DoPort, allScreens = false) {
  const screen = new FakeScreen();
  const stt = new FakeStt();
  const tts = new FakeTts();
  const llm = new FakeLlm();
  const states: BuddyState[] = [];
  const log: string[] = [];
  const timings: TimingRecord[] = [];
  const logged: HistoryEntry[] = [];
  const ui: UiPort = {
    setState: (s) => states.push(s),
    micStart: (id) => log.push(`micStart:${id}`),
    micStop: () => log.push('micStop'),
    playAudio: (id) => log.push(`play:${id}`),
    endAudio: (id) => log.push(`end:${id}`),
    stopAudio: () => log.push('stopAudio'),
    pointAt: (p, label) => log.push(`point:${Math.round(p.x)},${Math.round(p.y)}:${label}`),
    clearPoints: () => log.push('clearPoints'),
    setControl: (state) => log.push(`control:${state}`),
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
    ...(allScreens ? { allScreens: () => true } : {}),
    ...(agent ? { agent } : {}),
    maxWords: 12,
    onTurnLogged: (e) => logged.push(e),
    now: () => (now += 10),
  });
  return { o, stt, tts, llm, states, log, timings, history, screen, logged };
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

  it('with several screens, sends each one and points on the screen a tag names', async () => {
    const { o, llm, log, screen, timings } = setup(true, undefined, true);
    llm.deltas = ['It is on your right screen. [POINT:640,360:Save:screen2] Or here. [POINT:640,360:Open] [POINT:1,1:Gone:screen5]'];
    o.hotkeyDown();
    expect(screen.capturesAll).toBe(1);
    o.hotkeyUp();
    await flush();
    const call = llm.calls[0]!;
    expect(call.image).toBeUndefined();
    expect(call.images?.map((i) => i.label)).toEqual(['Screen 1 (1280x720):', 'Screen 2 (1280x720):']);
    expect(call.user).toContain('2 screens:\nScreen 1 (on the left, the mouse pointer is here): 1280x720 pixels.\nScreen 2 (on the right): 1280x720 pixels.');
    // Screen 2's centre is x 2020 + 960; an untagged point goes on the pointer's screen; screen 5 doesn't exist.
    expect(log.filter((l) => l.startsWith('point:'))).toEqual(['point:2980,540:Save', 'point:1060,540:Open']);
    o.audioFinished(1);
    expect(timings[0]?.screen).toMatchObject({ count: 2, bytes: 7 });
  });

  it('uses only the pointer screen when all screens is off', async () => {
    const { o, llm, screen } = setup(true);
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(screen.capturesAll).toBe(0);
    expect(llm.calls[0]!.image).toBeDefined();
    expect(llm.calls[0]!.images).toBeUndefined();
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

// ---------- Do mode ----------

let toolIds = 0;
const toolUse = (name: string, input: Record<string, unknown>) =>
  ({ type: 'tool_use', id: `toolu_${++toolIds}`, name, input, toolset_name: 'computer' }) as unknown as Anthropic.ContentBlock;
const say = (t: string) => ({ type: 'text', text: t, citations: null }) as Anthropic.ContentBlock;
const step = (content: Anthropic.ContentBlock[], stopReason = 'tool_use'): AgentStepResult => ({
  content,
  stopReason,
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

class FakeAgent implements DoPort {
  followUpMs = 60_000;
  mode: ModeSetting = 'auto';
  script: AgentStepResult[] = [];
  calls = 0;
  actions: ExecAction[] = [];
  /** Hold every action until this resolves. */
  hold: Promise<void> | undefined;
  onTakeover: ((why: 'mouse' | 'keyboard') => void) | undefined;
  watching = 0;
  logged: string[] = [];
  sent: Anthropic.MessageParam[][] = [];
  log(kind: string, text: string) {
    this.logged.push(`${kind}: ${text}`);
  }
  newTaskLogged(request: string) {
    this.logged.push(`task: ${request}`);
  }
  model() {
    return 'fake-do-model';
  }
  setting() {
    return this.mode;
  }
  newTask(shot: ScreenShot, request: string): DoTask {
    const llm: DoLlm = {
      step: async (o) => {
        this.sent.push([...o.messages]);
        const r = this.script[this.calls++] ?? step([say('All done.')], 'end_turn');
        for (const b of r.content) if (b.type === 'text') o.onText(b.text);
        o.onBlockEnd?.();
        return r;
      },
    };
    const screen = new FakeScreen();
    return new DoTask(
      {
        llm,
        screen,
        exec: {
          run: async (a, signal) => {
            this.actions.push(a);
            if (this.hold) {
              await Promise.race([
                this.hold,
                new Promise<void>((_, rej) => signal.addEventListener('abort', () => rej(new Error('Stopped')))),
              ]);
            }
            return 'OK';
          },
          cursor: () => ({ x: 0, y: 0 }),
        },
        limits: { maxSteps: 40, maxMs: 300_000, maxImages: 80, settleMs: 0 },
      },
      shot,
      request,
    );
  }
  watchTakeover(cb: (why: 'mouse' | 'keyboard') => void) {
    this.onTakeover = cb;
    this.watching++;
    return () => {
      this.watching--;
      this.onTakeover = undefined;
    };
  }
  stopWatching() {
    this.onTakeover = undefined;
  }
}

function setupDo() {
  const agent = new FakeAgent();
  const rest = setup(true, agent);
  rest.stt.transcript = 'Open TextEdit, make a new document and type hello world.';
  return { ...rest, agent };
}

describe('Orchestrator in Do mode', () => {
  it('routes a request to act to Do mode, narrates, acts and finishes', async () => {
    const { o, agent, tts, llm, log, timings } = setupDo();
    agent.script = [
      step([say('Opening TextEdit now.'), toolUse('key', { text: 'super+space' }), toolUse('type', { text: 'TextEdit' })]),
      step([say('Typing hello world.'), toolUse('type', { text: 'hello world' })]),
      step([say('Done, I typed hello world.')], 'end_turn'),
    ];
    o.hotkeyDown();
    o.hotkeyUp();
    await flush(30);

    expect(llm.calls).toHaveLength(0); // no Guide call
    expect(agent.actions.map((a) => a.kind)).toEqual(['key', 'type', 'type']);
    expect(tts.sentences).toEqual(['Opening TextEdit now.', 'Typing hello world.', 'Done, I typed hello world.']);
    expect(log).toContain('control:acting');
    expect(log.filter((l) => l.startsWith('control:')).at(-1)).toBe('control:off');
    expect(log.at(-1)).toBe('end:1');
    expect(agent.watching).toBe(0);

    o.audioFinished(1);
    expect(timings[0]?.mode).toBe('do');
    expect(timings[0]?.model).toBe('fake-do-model');
    expect(timings[0]?.do?.outcome).toBe('done');
    expect(timings[0]?.do?.steps).toHaveLength(3);
    expect(JSON.stringify(timings[0])).not.toContain('base64');
  });

  it('still answers questions in Guide mode', async () => {
    const { o, agent, stt, llm } = setupDo();
    stt.transcript = 'Where do I change my wallpaper?';
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(llm.calls).toHaveLength(1);
    expect(agent.calls).toBe(0);
  });

  it('lets Claude hand a request the patterns missed over to Do mode', async () => {
    const { o, agent, stt, llm, tts, timings } = setupDo();
    stt.transcript = 'What I want you to do right now is that go to Chrome and search for hotels in London.';
    llm.deltas = [' [D', 'O]'];
    agent.script = [step([say('Opening Chrome.'), toolUse('key', { text: 'super+space' })]), step([say('Done.')], 'end_turn')];
    o.hotkeyDown();
    o.hotkeyUp();
    await flush(30);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.system).toContain('reply with exactly [DO]');
    expect(agent.calls).toBe(2);
    expect(agent.logged).toContain('task: What I want you to do right now is that go to Chrome and search for hotels in London.');
    // The tag is never spoken.
    expect(tts.sentences).toEqual(['Opening Chrome.', 'Done.']);
    o.audioFinished(1);
    expect(timings[0]?.mode).toBe('do');
  });

  it('speaks a normal Guide answer that only starts like the tag', async () => {
    const { o, agent, stt, llm, tts } = setupDo();
    stt.transcript = 'What is this?';
    llm.deltas = ['[', 'DOC files open in Pages.]', ' It is a document.'];
    o.hotkeyDown();
    o.hotkeyUp();
    await flush(10);
    expect(agent.calls).toBe(0);
    expect(tts.sentences.join(' ')).toContain('It is a document.');
  });

  it('does not offer the handoff when Guide mode is forced', async () => {
    const { o, agent, stt, llm } = setupDo();
    agent.mode = 'guide';
    stt.transcript = 'What I want you to do is go to Chrome.';
    o.hotkeyDown();
    o.hotkeyUp();
    await flush(10);
    expect(llm.calls[0]!.system).not.toContain('[DO]');
  });

  it('pauses when you take over, keeps the Stop button, and continues when you say so', async () => {
    const { o, agent, stt, tts, log } = setupDo();
    agent.script = [step([toolUse('type', { text: 'hello' }), toolUse('key', { text: 'Return' })])];
    agent.hold = new Promise(() => undefined);
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(agent.actions).toHaveLength(1);

    agent.onTakeover?.('mouse');
    await flush();
    expect(o.doTask?.status).toBe('paused');
    expect(tts.sentences.at(-1)).toMatch(/^Paused, you have control/);
    expect(log.filter((l) => l.startsWith('control:')).at(-1)).toBe('control:paused');
    o.audioFinished(1);

    agent.hold = undefined;
    agent.script.push(step([say('Carrying on.')], 'end_turn'));
    stt.transcript = 'Okay, continue';
    o.hotkeyDown();
    o.hotkeyUp();
    await flush(30);
    expect(tts.sentences.at(-1)).toBe('Carrying on.');
    expect(o.doTask?.status).toBe('finished');
  });

  it('Escape twice stops the task and removes the border', async () => {
    const { o, agent, log } = setupDo();
    agent.script = [step([toolUse('type', { text: 'hello' })])];
    agent.hold = new Promise(() => undefined);
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    o.stopAll();
    await flush();
    expect(o.doTask).toBeUndefined();
    expect(log).toContain('control:off');
    expect(o.mode).toBe('idle');
  });

  it('saying stop ends a paused task', async () => {
    const { o, agent, stt, tts } = setupDo();
    agent.script = [step([toolUse('type', { text: 'hello' })])];
    agent.hold = new Promise(() => undefined);
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    agent.onTakeover?.('keyboard');
    await flush();
    o.audioFinished(1);

    stt.transcript = 'Stop';
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(o.doTask).toBeUndefined();
    expect(tts.sentences.at(-1)).toBe('Okay, stopped.');
  });

  it('pressing the hotkey while it acts pauses it, and your words go to the task', async () => {
    const { o, agent, stt } = setupDo();
    let finishAction!: () => void;
    agent.hold = new Promise((r) => (finishAction = r));
    agent.script = [step([toolUse('type', { text: 'Draft' }), toolUse('key', { text: 'Return' })])];
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();

    o.hotkeyDown(); // barge in
    expect(o.doTask?.status).toBe('paused');
    finishAction();
    agent.hold = undefined;
    agent.script.push(step([say('Shorter subject, done.')], 'end_turn'));
    stt.transcript = 'Also make the subject line shorter';
    o.hotkeyUp();
    await flush(30);
    // Only the action in progress ran; the next waited for your words.
    expect(agent.actions.map((a) => a.kind)).toEqual(['type']);
    expect(agent.calls).toBe(2);
    expect(o.doTask?.status).toBe('finished');
  });

  it('asks for Screen Recording when it cannot see the screen', async () => {
    const { o, screen, tts, agent } = setupDo();
    screen.allowed = false;
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    expect(agent.calls).toBe(0);
    expect(tts.sentences.at(-1)).toMatch(/Screen Recording permission/);
  });
});

describe('Orchestrator confirmations (M4)', () => {
  const confirmUse = (summary: string) =>
    ({ type: 'tool_use', id: `toolu_${++toolIds}`, name: 'request_confirmation', input: { summary } }) as unknown as Anthropic.ContentBlock;

  async function askToSend() {
    const ctx = setupDo();
    ctx.stt.transcript = 'Write an email to myself saying test and send it';
    ctx.agent.script = [
      step([say('Draft is ready.'), confirmUse('Send the email to you with the subject Test.')]),
      step([toolUse('left_click', { coordinate: [600, 300] })]),
      step([say('Sent.')], 'end_turn'),
    ];
    ctx.o.hotkeyDown();
    ctx.o.hotkeyUp();
    await flush(30);
    return ctx;
  }

  it('asks out loud and waits, with the Stop button showing', async () => {
    const { o, tts, agent, log } = await askToSend();
    expect(tts.sentences.at(-1)).toBe('Send the email to you with the subject Test. Shall I go ahead? Say yes, or press Enter.');
    expect(o.doTask?.pendingConfirmation?.via).toBe('tool');
    expect(agent.actions).toHaveLength(0);
    expect(log.filter((l) => l.startsWith('control:')).at(-1)).toBe('control:paused');
    expect(agent.logged).toContain('confirm: Send the email to you with the subject Test.');
  });

  it('a spoken yes carries on', async () => {
    const { o, stt, agent, tts } = await askToSend();
    o.audioFinished(1);
    stt.transcript = 'Yes, send it.';
    o.hotkeyDown();
    o.hotkeyUp();
    await flush(30);
    expect(agent.actions.map((a) => a.kind)).toEqual(['click']);
    expect(tts.sentences.at(-1)).toBe('Sent.');
    expect(agent.logged.some((l) => l.startsWith('approved: Send the email'))).toBe(true);
  });

  it('pressing Enter approves', async () => {
    const { o, agent } = await askToSend();
    o.audioFinished(1);
    o.confirmKey();
    await flush(30);
    expect(agent.actions.map((a) => a.kind)).toEqual(['click']);
    expect(o.doTask?.status).toBe('finished');
  });

  it('Enter does nothing when nothing is waiting', async () => {
    const { o, agent } = setupDo();
    o.confirmKey();
    await flush();
    expect(agent.calls).toBe(0);
  });

  it('anything but a yes declines, and Claude hears what you said', async () => {
    const { o, stt, agent } = await askToSend();
    o.audioFinished(1);
    stt.transcript = 'No, change the subject to Hello first';
    o.hotkeyDown();
    o.hotkeyUp();
    await flush(30);
    // (The fake Claude's next scripted turn clicks anyway; what matters is what it was told.)
    const lastMsg = agent.sent[1]!.at(-1)!.content as Anthropic.ToolResultBlockParam[];
    expect(String(lastMsg[0]?.content)).toContain('did not approve');
    expect(String(lastMsg[0]?.content)).toContain('change the subject to Hello first');
  });
});

describe('Orchestrator history and hands-free (M6)', () => {
  /** A hands-free turn's words, as the listener hands them over. */
  const voiceSession = (words: string) => {
    let resolve: (t: string) => void = () => undefined;
    const done = new Promise<string>((r) => (resolve = r));
    const session: SttSession = { pushAudio: () => undefined, finish: () => done, cancel: () => resolve('') };
    return { start: (_cb: SttCallbacks) => session, end: () => resolve(words) };
  };

  it('logs each finished turn for the History section', async () => {
    const { o, logged } = setup();
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    o.audioStarted(1);
    o.audioFinished(1);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ user: 'What is 12 times 9?', reply: '12 times 9 is 108. Anything else?', outcome: 'ok' });
  });

  it('logs only what was said when interrupted, and nothing for a tap', async () => {
    const { o, logged } = setup();
    o.hotkeyDown();
    o.hotkeyCancel();
    expect(logged).toHaveLength(0);
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    o.audioStarted(2);
    o.hotkeyDown(); // barge in
    expect(logged).toHaveLength(1);
    expect(logged[0]?.outcome).toBe('interrupted');
    expect(logged[0]?.reply).toBe('12 times 9 is 108. Anything else? …');
  });

  it('a voice-started turn answers without touching the microphone', async () => {
    const { o, llm, log } = setup();
    const v = voiceSession('What time is it?');
    o.voiceStart(v.start);
    expect(o.mode).toBe('listening');
    v.end();
    o.voiceEnd();
    await flush();
    expect(llm.calls[0]?.user).toBe('What time is it?');
    expect(log.filter((l) => l.startsWith('mic'))).toEqual([]);
  });

  it('starting to talk interrupts the answer and starts a new turn', async () => {
    const { o, log } = setup();
    const first = voiceSession('Tell me a story');
    o.voiceStart(first.start);
    first.end();
    o.voiceEnd();
    await flush();
    o.audioStarted(1);
    const second = voiceSession('Stop, something else');
    o.voiceStart(second.start);
    expect(log).toContain('stopAudio');
    expect(o.mode).toBe('listening');
  });

  it('interrupt() stops speaking and waits for your voice', async () => {
    const { o, log } = setup();
    o.hotkeyDown();
    o.hotkeyUp();
    await flush();
    o.audioStarted(1);
    o.interrupt();
    expect(log).toContain('stopAudio');
    expect(o.mode).toBe('idle');
  });

  it('noise (no words) cancels the voice turn quietly', async () => {
    const { o, llm, timings } = setup();
    const v = voiceSession('');
    o.voiceStart(v.start);
    o.voiceCancel();
    await flush();
    expect(llm.calls).toHaveLength(0);
    expect(timings[0]?.outcome).toBe('cancelled');
  });
});
