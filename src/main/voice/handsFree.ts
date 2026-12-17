// Hands-free mode: the microphone stays on and Deepgram Flux decides when
// you start and stop talking. Starting to talk acts like pressing the hotkey
// (screenshot, interrupt), stopping acts like releasing it.
//
// The buddy must not hear itself: while its voice is playing, and for a
// moment after, the microphone is replaced with silence (half duplex). To
// interrupt it while it talks, press the hotkey or Escape twice.
//
// Everything you say near the microphone goes to Deepgram while this is on,
// so it turns itself off after a quiet spell (config.handsFree.idleOffMinutes).

import type { SttCallbacks, SttClient, SttSession, ListenSession } from './stt/types';

export interface HandsFreeTarget {
  voiceStart(startStt: (cb: SttCallbacks) => SttSession): void;
  voiceEnd(): void;
  voiceCancel(): void;
}

export interface HandsFreeDeps {
  stt: SttClient;
  target: HandsFreeTarget;
  micStart(): void;
  micStop(): void;
  /** A short caption for the user. */
  notice(text: string): void;
  /** Called when it turns itself off (quiet too long, or Deepgram failed). */
  onAutoOff(reason: string): void;
  idleOffMs: number;
  echoTailMs: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  log?: (msg: string, data?: unknown) => void;
}

const MAX_RECONNECTS = 3;

export class HandsFree {
  private session: ListenSession | undefined;
  private turn: VoiceTurn | undefined;
  private on = false;
  private playing = false;
  private quietUntil = 0;
  private idleTimer: unknown;
  private retries = 0;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(private readonly d: HandsFreeDeps) {
    this.now = d.now ?? (() => performance.now());
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  }

  get active(): boolean {
    return this.on;
  }

  /** Throws if speech-to-text can't listen (no key). */
  start(): void {
    if (this.on) return;
    if (!this.d.stt.listen) throw new Error('This speech-to-text provider has no hands-free mode.');
    this.on = true;
    this.retries = 0;
    this.connect();
    this.d.micStart();
    this.armIdle();
    this.d.notice('Hands-free is on. Just start talking.');
  }

  stop(): void {
    if (!this.on) return;
    this.on = false;
    this.clearTimer(this.idleTimer);
    this.d.micStop();
    if (this.turn) {
      this.turn.end('');
      this.d.target.voiceCancel();
    }
    this.turn = undefined;
    const s = this.session;
    this.session = undefined;
    s?.close();
  }

  /** A microphone frame (16 kHz PCM). */
  push(pcm: Buffer): void {
    if (!this.on || !this.session) return;
    // Silence instead of the buddy's own voice, so the stream keeps its timing.
    const quiet = this.playing || this.now() < this.quietUntil;
    this.session.pushAudio(quiet ? Buffer.alloc(pcm.length) : pcm);
  }

  /** The buddy's voice started or stopped playing. */
  setPlaying(playing: boolean): void {
    if (this.playing && !playing) this.quietUntil = this.now() + this.d.echoTailMs;
    this.playing = playing;
  }

  private connect(): void {
    try {
      this.session = this.d.stt.listen!({
        onTurnStart: () => this.turnStart(),
        onUpdate: (text) => this.turn?.update(text),
        onTurnEnd: (text) => this.turnEnd(text),
        onClosed: (err) => this.closed(err),
      });
    } catch (err) {
      this.turnOff(err instanceof Error ? err.message : String(err));
    }
  }

  private turnStart(): void {
    if (!this.on) return;
    this.retries = 0;
    this.armIdle();
    const turn = new VoiceTurn();
    this.turn = turn;
    this.d.target.voiceStart((cb) => turn.attach(cb));
  }

  private turnEnd(text: string): void {
    const turn = this.turn;
    this.turn = undefined;
    if (!this.on || !turn) return;
    if (!text.trim()) {
      turn.end('');
      this.d.target.voiceCancel();
      return;
    }
    turn.end(text);
    this.d.target.voiceEnd();
  }

  private closed(err?: Error): void {
    if (!this.on) return;
    this.session = undefined;
    this.turn?.end('');
    this.turn = undefined;
    if (++this.retries > MAX_RECONNECTS) {
      this.turnOff(err?.message ?? 'the connection kept closing');
      return;
    }
    this.d.log?.('hands-free reconnecting', { err: err?.message, attempt: this.retries });
    this.setTimer(() => {
      if (this.on && !this.session) this.connect();
    }, 1000 * this.retries);
  }

  private armIdle(): void {
    this.clearTimer(this.idleTimer);
    this.idleTimer = this.setTimer(() => {
      const minutes = Math.round(this.d.idleOffMs / 60_000);
      this.turnOff(`nothing was said for ${minutes} minute${minutes === 1 ? '' : 's'}`);
    }, this.d.idleOffMs);
  }

  private turnOff(reason: string): void {
    this.stop();
    this.d.notice(`Hands-free is off: ${reason}.`);
    this.d.onAutoOff(reason);
  }
}

/** One turn's words, handed to the orchestrator like a push-to-talk session. */
class VoiceTurn implements SttSession {
  private cb: SttCallbacks | undefined;
  private text = '';
  private done = false;
  private waiters: Array<(t: string) => void> = [];

  attach(cb: SttCallbacks): SttSession {
    this.cb = cb;
    if (this.text) cb.onPartial(this.text);
    return this;
  }

  update(text: string): void {
    if (this.done) return;
    this.text = text;
    this.cb?.onPartial(text);
  }

  end(text: string): void {
    if (this.done) return;
    this.done = true;
    this.text = text;
    for (const w of this.waiters.splice(0)) w(text);
  }

  pushAudio(): void {
    // Audio goes to the hands-free session, not per turn.
  }

  finish(): Promise<string> {
    return this.done ? Promise.resolve(this.text) : new Promise((r) => this.waiters.push(r));
  }

  cancel(): void {
    this.end('');
  }
}
