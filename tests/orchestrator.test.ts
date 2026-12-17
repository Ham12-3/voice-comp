import { describe, expect, it } from 'vitest';
import { ChatHistory } from '../src/main/agent/history';
import type { StreamOptions, StreamResult } from '../src/main/agent/claudeClient';
import { Orchestrator, type LlmPort, type UiPort } from '../src/main/orchestrator';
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

function setup() {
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
    systemPrompt: 'sys',
    maxWords: 12,
    now: () => (now += 10),
  });
  return { o, stt, tts, llm, states, log, timings, history };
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
