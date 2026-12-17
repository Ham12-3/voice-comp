// The one state machine: idle -> listening -> thinking -> speaking -> idle.
// Each push-to-talk press is a "turn" with its own AbortController, so any
// new event (hotkey, Escape twice, error) can cancel STT, Claude, TTS and
// playback at once.
//
// Guide mode (M2): a screenshot is taken the moment the hotkey goes down, so
// it is ready when you stop talking. Claude's [POINT...] tags are tied to the
// sentence they follow, and the buddy flies there when that sentence starts
// playing.
//
// Everything it talks to is injected, so it is unit tested with fakes.

import type { BuddyState } from '../shared/ipc';
import type { ChatHistory } from './agent/history';
import type { StreamOptions, StreamResult } from './agent/claudeClient';
import { PointTagParser } from './agent/pointTags';
import { GUIDE_PROMPT, VOICE_CHAT_PROMPT, guideUserText } from './agent/prompts';
import { imageToScreen } from './screen/coords';
import type { Point, ScreenPort, ScreenShot } from './screen/types';
import type { TimingKey, TimingRecord, TimingSink } from './timings';
import { AsyncQueue } from './util/asyncQueue';
import { SentenceChunker } from './voice/sentenceChunker';
import { toSpeech } from './voice/speechText';
import type { SttClient, SttSession } from './voice/stt/types';
import type { PcmOut, TtsClient } from './voice/tts/types';

export interface LlmPort {
  readonly model: string;
  warm(): void;
  stream(opts: StreamOptions): Promise<StreamResult>;
  describeError(err: unknown): string;
}

export interface UiPort {
  setState(s: BuddyState): void;
  micStart(turnId: number): void;
  micStop(): void;
  playAudio(turnId: number, chunk: PcmOut): void;
  endAudio(turnId: number): void;
  stopAudio(): void;
  /** Fly the buddy to a global screen point. */
  pointAt(p: Point, label: string): void;
  clearPoints(): void;
}

export interface OrchestratorDeps {
  stt: SttClient;
  pickTts(): TtsClient;
  llm: LlmPort;
  ui: UiPort;
  history: ChatHistory;
  timings: TimingSink;
  /** Without it (or without permission) the buddy answers by voice only. */
  screen?: ScreenPort;
  maxWords: number;
  maxPoints?: number;
  captureTimeoutMs?: number;
  now?: () => number;
  log?: (msg: string, data?: unknown) => void;
}

type Phase = 'listening' | 'finalizing' | 'responding' | 'done';

interface Turn {
  id: number;
  phase: Phase;
  abort: AbortController;
  stt?: SttSession;
  shot?: Promise<ScreenShot | undefined>;
  ttsName: string;
  user: string;
  reply: string;
  spoken: string[];
  points: number;
  marks: Partial<Record<Mark, number>>;
  tokens?: TimingRecord['tokens'];
  screen?: TimingRecord['screen'];
  error?: string;
}

type Mark =
  | 'press'
  | 'screenshot'
  | 'firstMicFrame'
  | 'release'
  | 'final'
  | 'firstToken'
  | 'firstSentence'
  | 'firstAudio'
  | 'firstSound'
  | 'done';

/** A sentence sent to TTS, with the points to show when it starts playing. */
interface Spoken {
  text: string;
  points: Array<{ at: Point; label: string }>;
  played: boolean;
}

export class Orchestrator {
  private turn: Turn | undefined;
  private nextId = 1;
  private readonly now: () => number;

  constructor(private readonly d: OrchestratorDeps) {
    this.now = d.now ?? (() => performance.now());
  }

  get mode(): BuddyState['mode'] {
    const t = this.turn;
    if (!t || t.phase === 'done') return 'idle';
    if (t.phase === 'listening') return 'listening';
    return t.marks.firstAudio === undefined ? 'thinking' : 'speaking';
  }

  // ---------- inputs ----------

  hotkeyDown(): void {
    const pressAt = this.now();
    const current = this.turn;
    if (current && current.phase !== 'done') {
      if (current.phase === 'listening') return; // already listening
      this.stopTurn(current, 'interrupted', pressAt);
    }
    this.startTurn(pressAt);
  }

  hotkeyUp(): void {
    const t = this.turn;
    if (!t || t.phase !== 'listening') return;
    t.marks.release = this.now();
    t.phase = 'finalizing';
    this.d.ui.micStop();
    this.d.ui.setState({ mode: 'thinking' });
    void this.finalizeAndRespond(t);
  }

  /** Released too fast, or the user was typing a shortcut. */
  hotkeyCancel(): void {
    const t = this.turn;
    if (!t || t.phase !== 'listening') return;
    this.stopTurn(t, 'cancelled');
    this.d.ui.setState({ mode: 'idle' });
  }

  /** Escape twice: stop everything. */
  stopAll(): void {
    const t = this.turn;
    if (!t || t.phase === 'done') return;
    this.stopTurn(t, 'cancelled', this.now());
    this.d.ui.clearPoints();
    this.d.ui.setState({ mode: 'idle', caption: 'Stopped.', captionKind: 'notice' });
  }

  micFrame(pcm: Buffer): void {
    const t = this.turn;
    if (!t || t.phase === 'done') return;
    t.marks.firstMicFrame ??= this.now();
    // Frames that arrive after release (the final flush) still count.
    if (t.phase === 'listening' || t.phase === 'finalizing') t.stt?.pushAudio(pcm);
  }

  micError(message: string): void {
    const t = this.turn;
    this.log('mic error', { message });
    if (t && t.phase !== 'done') {
      t.error = `mic: ${message}`;
      this.stopTurn(t, 'error');
    }
    this.notice(`I can't use the microphone: ${message}`);
  }

  audioStarted(turnId: number): void {
    const t = this.turn;
    if (t && t.id === turnId) t.marks.firstSound ??= this.now();
  }

  audioFinished(turnId: number): void {
    const t = this.turn;
    if (!t || t.id !== turnId || t.phase !== 'responding') return;
    this.completeTurn(t);
  }

  // ---------- turn lifecycle ----------

  private startTurn(pressAt: number): void {
    const tts = this.d.pickTts();
    const t: Turn = {
      id: this.nextId++,
      phase: 'listening',
      abort: new AbortController(),
      ttsName: tts.name,
      user: '',
      reply: '',
      spoken: [],
      points: 0,
      marks: { press: pressAt },
    };
    this.turn = t;
    this.d.ui.clearPoints();
    this.d.ui.setState({ mode: 'listening', caption: 'Listening…', captionKind: 'user' });
    this.d.ui.micStart(t.id);

    // Screenshot now, while the user talks, so it is ready on release.
    if (this.d.screen?.available()) {
      t.shot = this.d.screen.capture().then(
        (shot) => {
          t.marks.screenshot = this.now();
          t.screen = {
            width: shot.width,
            height: shot.height,
            bytes: shot.data.length,
            format: shot.mediaType,
            captureMs: shot.captureMs,
          };
          return shot;
        },
        (err: unknown) => {
          t.error ??= `screen: ${errMessage(err)}`;
          this.log('screenshot failed', { err: errMessage(err) });
          return undefined;
        },
      );
    }

    try {
      t.stt = this.d.stt.start({
        onPartial: (text) => {
          if (this.turn !== t || t.phase === 'done') return;
          t.user = text;
          if (t.phase === 'listening' && text) {
            this.d.ui.setState({ mode: 'listening', caption: text, captionKind: 'user' });
          }
        },
        onError: (err) => {
          if (this.turn !== t || t.phase === 'done') return;
          t.error = `stt: ${err.message}`;
          this.log('stt error', { err: err.message });
        },
      });
    } catch (err) {
      t.error = `stt: ${errMessage(err)}`;
      this.stopTurn(t, 'error');
      this.notice(errMessage(err));
      return;
    }

    // Warm up while the user talks.
    tts.prepare?.();
    this.d.llm.warm();
  }

  private async finalizeAndRespond(t: Turn): Promise<void> {
    let text = '';
    try {
      text = (await t.stt?.finish()) ?? '';
    } catch (err) {
      t.error = `stt: ${errMessage(err)}`;
    }
    if (this.turn !== t || t.phase === 'done') return;
    t.marks.final = this.now();
    t.user = text.trim();

    if (!t.user) {
      const sttFailed = t.error?.startsWith('stt:');
      this.stopTurn(t, sttFailed ? 'error' : 'empty');
      this.notice(sttFailed ? "I couldn't hear you. Check your Deepgram key and connection." : "I didn't catch that.");
      return;
    }

    t.phase = 'responding';
    this.d.ui.setState({ mode: 'thinking', caption: t.user, captionKind: 'user' });
    await this.respond(t);
  }

  private async respond(t: Turn): Promise<void> {
    const { signal } = t.abort;
    const shot = t.shot
      ? await withTimeout(t.shot, this.d.captureTimeoutMs ?? 1500)
      : undefined;
    if (signal.aborted || this.turn !== t) return;
    if (t.shot && !shot) this.log('answering without a screenshot');

    const sentences = new AsyncQueue<string>();
    const chunker = new SentenceChunker(this.d.maxWords);
    const tags = new PointTagParser();
    const maxPoints = this.d.maxPoints ?? 3;
    const queue: Spoken[] = [];
    let waiting: Spoken['points'] = [];
    let lastSent: Spoken | undefined;

    const show = (p: Spoken['points'][number]) => {
      if (!signal.aborted) this.d.ui.pointAt(p.at, p.label);
    };
    const emit = (text: string) => {
      t.marks.firstSentence ??= this.now();
      const s: Spoken = { text, points: waiting, played: false };
      waiting = [];
      queue.push(s);
      lastSent = s;
      sentences.push(text);
    };
    /** A tag goes with the sentence it follows, or the one it sits inside. */
    const addPoint = (x: number, y: number, label: string) => {
      if (!shot || t.points >= maxPoints) return;
      const at = imageToScreen({ x, y }, shot);
      if (!at) {
        this.log('point outside the screenshot', { x, y, label });
        return;
      }
      t.points++;
      const p = { at, label };
      if (!chunker.hasPendingText && lastSent) {
        if (lastSent.played) show(p);
        else lastSent.points.push(p);
      } else {
        waiting.push(p);
      }
    };
    const onText = (delta: string) => {
      for (const seg of tags.push(delta)) {
        if (seg.type === 'text') for (const s of chunker.push(seg.text)) emit(s);
        else addPoint(seg.x, seg.y, seg.label);
      }
    };
    const finish = () => {
      for (const seg of tags.flush()) {
        if (seg.type === 'text') for (const s of chunker.push(seg.text)) emit(s);
        else addPoint(seg.x, seg.y, seg.label);
      }
      for (const s of chunker.flush()) emit(s);
      // Points after the last sentence go with it.
      if (waiting.length > 0) {
        if (lastSent && !lastSent.played) lastSent.points.push(...waiting);
        else waiting.forEach(show);
        waiting = [];
      }
    };

    const tts = this.d.pickTts();
    t.ttsName = tts.name;
    const speaking = tts
      .speak(sentences, {
        signal,
        onAudio: (chunk) => {
          if (signal.aborted) return;
          if (t.marks.firstAudio === undefined) {
            t.marks.firstAudio = this.now();
            this.d.ui.setState({ mode: 'speaking' });
          }
          this.d.ui.playAudio(t.id, chunk);
        },
        onSentenceAudio: (text) => {
          if (signal.aborted) return;
          t.spoken.push(text);
          const s = queue.find((q) => !q.played && q.text === text);
          if (s) {
            s.played = true;
            s.points.forEach(show);
          }
          this.d.ui.setState({ mode: 'speaking', caption: t.spoken.join(' '), captionKind: 'assistant' });
        },
      })
      .catch((err: unknown) => {
        if (signal.aborted) return;
        t.error = `tts: ${errMessage(err)}`;
        this.log('tts error', { err: errMessage(err) });
      });

    try {
      const opts: StreamOptions = {
        system: shot ? GUIDE_PROMPT : VOICE_CHAT_PROMPT,
        history: this.d.history.messages(),
        user: shot ? guideUserText(shot, t.user) : t.user,
        signal,
        onText: (delta) => {
          if (signal.aborted) return;
          t.marks.firstToken ??= this.now();
          t.reply += delta;
          onText(delta);
        },
      };
      if (shot) opts.image = { data: shot.data, mediaType: shot.mediaType };
      const result = await this.d.llm.stream(opts);
      t.tokens = { input: result.inputTokens, output: result.outputTokens, cacheRead: result.cacheReadTokens };
      finish();
      if (!toSpeech(t.reply)) emit("Sorry, I don't have an answer for that.");
    } catch (err) {
      if (signal.aborted) return;
      t.error = `llm: ${errMessage(err)}`;
      this.log('llm error', { err: errMessage(err) });
      finish();
      emit(this.d.llm.describeError(err));
    } finally {
      sentences.end();
    }

    await speaking;
    if (signal.aborted || this.turn !== t) return;
    if (t.error?.startsWith('tts:') && t.marks.firstAudio === undefined) {
      this.stopTurn(t, 'error');
      this.notice(`My voice failed: ${t.error.slice(5)}`);
      return;
    }
    // Playback reports audioFinished when the last chunk has played.
    this.d.ui.endAudio(t.id);
  }

  private completeTurn(t: Turn): void {
    t.marks.done = this.now();
    t.phase = 'done';
    const reply = toSpeech(t.reply) || t.spoken.join(' ');
    this.d.history.add({ user: t.user, assistant: reply });
    this.writeTiming(t, t.error && !t.error.startsWith('screen:') ? 'error' : 'ok');
    this.d.ui.setState(reply ? { mode: 'idle', caption: reply, captionKind: 'assistant' } : { mode: 'idle' });
  }

  /** Cancels everything in flight for this turn. */
  private stopTurn(t: Turn, outcome: TimingRecord['outcome'], interruptAt?: number): void {
    if (t.phase === 'done') return;
    const wasListening = t.phase === 'listening';
    t.phase = 'done';
    t.abort.abort();
    t.stt?.cancel();
    this.d.ui.stopAudio();
    if (wasListening) this.d.ui.micStop();
    const stopAt = this.now();
    if (outcome === 'interrupted' && t.user) {
      // Keep only what was actually spoken.
      const said = t.spoken.join(' ');
      this.d.history.add({ user: t.user, assistant: said ? `${said} …` : '' });
    }
    const extra: Partial<Record<TimingKey, number>> =
      interruptAt !== undefined ? { bargeInToStop: stopAt - interruptAt } : {};
    this.writeTiming(t, outcome, extra);
  }

  private writeTiming(
    t: Turn,
    outcome: TimingRecord['outcome'],
    extra: Partial<Record<TimingKey, number>> = {},
  ): void {
    const m = t.marks;
    const ms: Partial<Record<TimingKey, number>> = { ...extra };
    const span = (key: TimingKey, a: number | undefined, b: number | undefined) => {
      if (a !== undefined && b !== undefined) ms[key] = Math.round((b - a) * 10) / 10;
    };
    span('holdMs', m.press, m.release);
    span('pressToScreenshot', m.press, m.screenshot);
    span('pressToFirstMicFrame', m.press, m.firstMicFrame);
    span('releaseToFinalTranscript', m.release, m.final);
    span('transcriptToFirstToken', m.final, m.firstToken);
    span('firstTokenToFirstSentence', m.firstToken, m.firstSentence);
    span('firstSentenceToFirstAudio', m.firstSentence, m.firstAudio);
    span('releaseToFirstSound', m.release, m.firstSound);
    span('releaseToDone', m.release, m.done);
    const record: TimingRecord = {
      ts: new Date().toISOString(),
      turnId: t.id,
      outcome,
      mode: t.screen ? 'guide' : 'chat',
      stt: this.d.stt.name,
      tts: t.ttsName,
      model: this.d.llm.model,
      ms,
    };
    if (t.tokens) record.tokens = t.tokens;
    if (t.screen) record.screen = t.screen;
    if (t.points) record.points = t.points;
    if (t.error) record.error = t.error;
    this.d.timings.write(record);
  }

  private notice(text: string): void {
    this.d.ui.setState({ mode: 'error', caption: text, captionKind: 'notice' });
  }

  private log(msg: string, data?: unknown): void {
    this.d.log?.(msg, data);
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Resolves to undefined if p takes longer than ms. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}
