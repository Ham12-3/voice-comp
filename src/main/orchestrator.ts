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
// Do mode (M3): when you ask it to do something, a DoTask takes control of
// the mouse and keyboard and its narration is spoken as it works. Pressing the
// hotkey pauses it after the current action and your words go to it; moving
// the mouse or typing pauses it at once; Escape twice, the Stop button or
// saying "stop" ends it.
//
// Everything it talks to is injected, so it is unit tested with fakes.

import type { ActionLogKind, BuddyState, ControlState, HistoryEntry } from '../shared/ipc';
import type { ChatHistory } from './agent/history';
import type { StreamOptions, StreamResult } from './agent/claudeClient';
import type { DoOutcome, DoStepInfo, DoTask } from './agent/doMode';
import { PointTagParser } from './agent/pointTags';
import { routeRequest, type ModeSetting, type Route, type TaskState } from './agent/router';
import {
  GUIDE_HANDOFF_PROMPT,
  GUIDE_PROMPT,
  HANDOFF_TAG,
  VOICE_CHAT_PROMPT,
  guideUserText,
  guideUserTextMulti,
  screenLabel,
} from './agent/prompts';
import { imageToScreen } from './screen/coords';
import type { Point, ScreenInfo, ScreenPort, ScreenSet, ScreenShot } from './screen/types';
import type { TimingKey, TimingRecord, TimingSink } from './timings';
import { AsyncQueue } from './util/asyncQueue';
import { SentenceChunker } from './voice/sentenceChunker';
import { toSpeech } from './voice/speechText';
import type { SttCallbacks, SttClient, SttSession } from './voice/stt/types';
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
  /** Do mode: the "AI in control" border and Stop button. */
  setControl(state: ControlState): void;
}

/** What the orchestrator needs to run Do mode. */
export interface DoPort {
  /** Model used for Do mode right now (for logs). */
  model(): string;
  setting(): ModeSetting;
  newTask(shot: ScreenShot, request: string, screens?: ScreenInfo[]): DoTask;
  /** Calls back once if the user moves the mouse or types. Returns a stop function. */
  watchTakeover(onTakeover: (why: 'mouse' | 'keyboard') => void): () => void;
  stopWatching(): void;
  /** A finished task takes follow-ups ("yes, send it") for this long. */
  followUpMs: number;
  /** The action log (spec section 11). */
  log?(kind: ActionLogKind, text: string): void;
  newTaskLogged?(request: string): void;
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
  /** Without it, every request is answered in Guide mode. */
  agent?: DoPort;
  maxWords: number;
  maxPoints?: number;
  captureTimeoutMs?: number;
  /** Guide mode sees every screen (default: only the pointer's). */
  allScreens?(): boolean;
  /** Every finished turn, for the History section (in memory only). */
  onTurnLogged?(entry: HistoryEntry): void;
  now?: () => number;
  log?: (msg: string, data?: unknown) => void;
}

type Phase = 'listening' | 'finalizing' | 'responding' | 'done';

interface Turn {
  id: number;
  phase: Phase;
  /** Started by your voice (hands-free): the mic stays on afterwards. */
  handsFree?: boolean;
  abort: AbortController;
  stt?: SttSession;
  /** The pointer's screen (Do mode works on one screen). */
  shot?: Promise<ScreenShot | undefined>;
  /** Every screen, when Guide mode may see them all. */
  screens?: Promise<ScreenSet | undefined>;
  ttsName: string;
  user: string;
  reply: string;
  spoken: string[];
  points: number;
  marks: Partial<Record<Mark, number>>;
  tokens?: TimingRecord['tokens'];
  screen?: TimingRecord['screen'];
  doMode?: { outcome: string; steps: DoStepInfo[] };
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

/** Enter approves a pending confirmation only this soon after it was asked. */
const CONFIRM_KEY_WINDOW_MS = 120_000;

export class Orchestrator {
  private turn: Turn | undefined;
  private task: DoTask | undefined;
  /** Do runs still winding down; the border stays while any is active. */
  private doRuns = 0;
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
      // A Do task finishes its current action, then waits for your words.
      this.task?.pause('interrupt');
      this.stopTurn(current, 'interrupted', pressAt);
    }
    this.startTurn(pressAt);
  }

  hotkeyUp(): void {
    const t = this.turn;
    if (!t || t.phase !== 'listening') return;
    t.marks.release = this.now();
    t.phase = 'finalizing';
    if (!t.handsFree) this.d.ui.micStop();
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

  // ---------- hands-free (voice starts and ends the turn) ----------

  /**
   * You started talking. Like pressing the hotkey: screenshot now, and
   * anything in progress is interrupted. The session gives this turn's words.
   */
  voiceStart(startStt: (cb: SttCallbacks) => SttSession): void {
    const at = this.now();
    const current = this.turn;
    if (current && current.phase !== 'done') {
      if (current.phase === 'listening') return;
      this.task?.pause('interrupt');
      this.stopTurn(current, 'interrupted', at);
    }
    this.startTurn(at, startStt);
  }

  /** You stopped talking: like releasing the hotkey. */
  voiceEnd(): void {
    this.hotkeyUp();
  }

  /** Noise, not words: drop the turn quietly. */
  voiceCancel(): void {
    this.hotkeyCancel();
  }

  /** Hands-free: the hotkey interrupts whatever is happening. */
  interrupt(): void {
    const t = this.turn;
    if (!t || t.phase === 'done' || t.phase === 'listening') return;
    this.task?.pause('interrupt');
    this.stopTurn(t, 'interrupted', this.now());
    this.d.ui.setState({ mode: 'idle', caption: 'Okay, listening.', captionKind: 'notice' });
  }

  /** Escape twice or the Stop button: stop everything, Do task included. */
  stopAll(): void {
    const t = this.turn;
    const hadTask = this.endTask();
    if ((!t || t.phase === 'done') && !hadTask) return;
    if (t && t.phase !== 'done') this.stopTurn(t, 'cancelled', this.now());
    this.d.ui.clearPoints();
    this.d.ui.setState({ mode: 'idle', caption: 'Stopped.', captionKind: 'notice' });
  }

  /** The Do task, if one is running or waiting for you. */
  get doTask(): DoTask | undefined {
    return this.task;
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

  private startTurn(pressAt: number, startStt?: (cb: SttCallbacks) => SttSession): void {
    const tts = this.d.pickTts();
    const t = this.newTurn(pressAt, 'listening');
    if (startStt) t.handsFree = true;
    this.d.ui.clearPoints();
    this.d.ui.setState({ mode: 'listening', caption: 'Listening…', captionKind: 'user' });
    if (!t.handsFree) this.d.ui.micStart(t.id);

    // Screenshot now, while the user talks, so it is ready on release.
    if (this.d.screen?.available()) {
      const screen = this.d.screen;
      const capture: Promise<ScreenSet> =
        screen.captureAll && this.d.allScreens?.()
          ? screen.captureAll()
          : screen.capture().then((shot) => ({ shots: [shot], pointer: 0, screens: screen.screens?.() ?? [] }));
      t.screens = capture.then(
        (set) => {
          t.marks.screenshot = this.now();
          const shot = set.shots[set.pointer]!;
          t.screen = {
            width: shot.width,
            height: shot.height,
            bytes: set.shots.reduce((n, x) => n + x.data.length, 0),
            format: shot.mediaType,
            captureMs: Math.max(...set.shots.map((x) => x.captureMs)),
            ...(set.shots.length > 1 ? { count: set.shots.length } : {}),
          };
          return set;
        },
        (err: unknown) => {
          t.error ??= `screen: ${errMessage(err)}`;
          this.log('screenshot failed', { err: errMessage(err) });
          return undefined;
        },
      );
      t.shot = t.screens.then((set) => set?.shots[set.pointer]);
    }

    try {
      t.stt = (startStt ?? ((cb: SttCallbacks) => this.d.stt.start(cb)))({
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

  private newTurn(pressAt: number, phase: Phase): Turn {
    const t: Turn = {
      id: this.nextId++,
      phase,
      abort: new AbortController(),
      ttsName: this.d.pickTts().name,
      user: '',
      reply: '',
      spoken: [],
      points: 0,
      marks: { press: pressAt },
    };
    this.turn = t;
    return t;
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
    const route: Route = this.d.agent
      ? routeRequest(t.user, this.d.agent.setting(), this.taskState())
      : 'guide';
    if (route === 'stop') {
      this.endTask();
      await this.sayOnly(t, 'Okay, stopped.');
    } else if (route === 'do' || route === 'continue' || route === 'approve' || route === 'decline') {
      await this.runDo(t, route);
    } else {
      // Auto mode with no task: Claude may hand a request to act over to Do mode.
      const handoff = this.d.agent?.setting() === 'auto' && this.taskState() === 'none';
      if ((await this.respond(t, handoff)) === 'handoff') {
        this.log('guide handed the request to do mode');
        t.reply = '';
        await this.runDo(t, 'do');
      }
    }
  }

  // ---------- Do mode ----------

  private taskState(): TaskState {
    const task = this.task;
    if (!task) return 'none';
    if (task.pendingConfirmation) return 'confirming';
    if (task.status === 'paused') return 'paused';
    if (task.status === 'finished' && task.idleFor() < (this.d.agent?.followUpMs ?? 0)) return 'awaiting';
    if (task.status === 'running') return 'paused'; // being interrupted right now
    this.task = undefined;
    return 'none';
  }

  /** Stops and forgets the Do task. True if there was one. */
  private endTask(): boolean {
    const task = this.task;
    if (!task) return false;
    this.task = undefined;
    task.stop();
    this.d.agent?.stopWatching();
    this.d.ui.setControl('off');
    return true;
  }

  /** Enter pressed: approves a pending confirmation (spec: "say yes or press Enter"). */
  confirmKey(): void {
    const task = this.task;
    const t = this.turn;
    if (!task?.pendingConfirmation || !this.d.agent) return;
    if (t && t.phase === 'listening') return; // you are talking
    if (task.idleFor() > CONFIRM_KEY_WINDOW_MS) return;
    // Still asking out loud: cut the question short.
    if (t && t.phase !== 'done') this.stopTurn(t, 'interrupted', this.now());
    const turn = this.newTurn(this.now(), 'responding');
    turn.user = '(pressed Enter)';
    this.d.ui.setState({ mode: 'thinking', caption: 'Approved.', captionKind: 'user' });
    void this.runDo(turn, 'approve');
  }

  private async runDo(t: Turn, route: 'do' | 'continue' | 'approve' | 'decline'): Promise<void> {
    const agent = this.d.agent!;
    const { signal } = t.abort;
    t.doMode = { outcome: 'started', steps: [] };
    const set = t.screens ? await withTimeout(t.screens, this.d.captureTimeoutMs ?? 1500) : undefined;
    const shot = set?.shots[set.pointer];
    if (signal.aborted || this.turn !== t) return;

    let task = this.task;
    if ((route === 'approve' || route === 'decline') && task?.pendingConfirmation) {
      const what = task.pendingConfirmation.summary;
      task.answer(route === 'approve', t.user);
      agent.log?.(route === 'approve' ? 'approved' : 'declined', `${what} (you said: ${t.user})`);
    } else if (route !== 'do' && task && task.status !== 'stopped') {
      task.addUserText(t.user, set?.shots);
    } else {
      this.endTask();
      if (!shot) {
        t.doMode.outcome = 'no-screen';
        await this.sayOnly(
          t,
          this.d.screen?.available()
            ? "I couldn't capture the screen, so I can't do that."
            : 'I need Screen Recording permission before I can do that.',
        );
        return;
      }
      task = agent.newTask(shot, t.user, set?.screens);
      agent.newTaskLogged?.(t.user);
      this.task = task;
    }

    const speech = this.speechFor(t);
    this.doRuns++;
    this.d.ui.setControl('acting');
    let tookOver = false;
    const unwatch = agent.watchTakeover(() => {
      if (this.task !== task) return;
      tookOver = true;
      task.pause('takeover');
    });

    let outcome: DoOutcome | 'error' = 'done';
    try {
      outcome = await task.run({
        say: (delta) => {
          t.marks.firstToken ??= this.now();
          speech.say(delta);
        },
        flush: () => speech.flush(),
        onAction: (text) => {
          agent.log?.('action', text);
          if (!signal.aborted) this.d.ui.setState({ mode: 'acting' });
        },
        onSafety: (e) => {
          // The voice turn logs the user's answer itself.
          if (e.kind === 'confirm' || e.kind === 'blocked') agent.log?.(e.kind, e.text);
        },
        onStep: (info) => t.doMode?.steps.push(info),
      });
    } catch (err) {
      outcome = 'error';
      t.error = `llm: ${errMessage(err)}`;
      this.log('do mode error', { err: errMessage(err) });
      if (!signal.aborted) speech.line(this.d.llm.describeError(err));
    } finally {
      unwatch();
      // A paused task keeps its Stop button until you continue or stop it.
      if (--this.doRuns === 0) this.d.ui.setControl(this.task?.status === 'paused' ? 'paused' : 'off');
    }
    t.doMode.outcome = tookOver ? 'takeover' : outcome;
    speech.flush();
    if (tookOver) agent.log?.('takeover', 'You moved the mouse or typed; paused.');
    else if (outcome === 'error') agent.log?.('error', t.error ?? 'error');
    else if (outcome !== 'confirm') agent.log?.(outcome, `After ${task.stepCount} steps.`);

    if (!signal.aborted && this.turn === t) {
      if (tookOver) speech.line('Paused, you have control. Say continue when you want me to go on.');
      else if (outcome === 'confirm' && task.pendingConfirmation) {
        const summary = task.pendingConfirmation.summary.replace(/[.!?]+$/, '');
        speech.line(`${summary}. Shall I go ahead? Say yes, or press Enter.`);
      }
      else if (outcome === 'limit') {
        if (task.exhausted) {
          this.endTask();
          speech.line("This task has run too long for me to keep track. Let's start it again.");
        } else speech.line("I've reached my step limit. Say continue to keep going, or stop.");
      } else if (outcome === 'stopped') speech.line('Stopped.');
    }
    if (outcome === 'stopped' && this.task === task) this.task = undefined;

    await speech.done();
    if (signal.aborted || this.turn !== t) return;
    this.d.ui.endAudio(t.id);
  }

  /** Speaks one line in this turn and ends it (no Claude call). */
  private async sayOnly(t: Turn, text: string): Promise<void> {
    const speech = this.speechFor(t);
    speech.line(text);
    t.reply = text;
    await speech.done();
    if (t.abort.signal.aborted || this.turn !== t) return;
    this.d.ui.endAudio(t.id);
  }

  /**
   * Speech for a turn that talks in bursts (Do mode): each burst of text gets
   * its own TTS stream, played one after another, so a long silence between
   * steps never times out a socket.
   */
  private speechFor(t: Turn): { say(delta: string): void; flush(): void; line(text: string): void; done(): Promise<void> } {
    const { signal } = t.abort;
    const tts = this.d.pickTts();
    t.ttsName = tts.name;
    const chunker = new SentenceChunker(this.d.maxWords);
    let queue: AsyncQueue<string> | undefined;
    let chain: Promise<void> = Promise.resolve();

    const push = (sentence: string) => {
      const text = toSpeech(sentence);
      if (!text || signal.aborted) return;
      t.marks.firstSentence ??= this.now();
      if (!queue) {
        const q = new AsyncQueue<string>();
        queue = q;
        chain = chain.then(() =>
          tts
            .speak(q, {
              signal,
              onAudio: (chunk) => {
                if (signal.aborted) return;
                t.marks.firstAudio ??= this.now();
                this.d.ui.playAudio(t.id, chunk);
              },
              onSentenceAudio: (said) => {
                if (signal.aborted) return;
                t.spoken.push(said);
                const mode = this.task?.status === 'running' ? 'acting' : 'speaking';
                this.d.ui.setState({ mode, caption: t.spoken.slice(-2).join(' '), captionKind: 'assistant' });
              },
            })
            .catch((err: unknown) => {
              if (signal.aborted) return;
              t.error ??= `tts: ${errMessage(err)}`;
              this.log('tts error', { err: errMessage(err) });
            }),
        );
      }
      t.reply += (t.reply ? ' ' : '') + text;
      queue.push(text);
    };
    const flush = () => {
      for (const s of chunker.flush()) push(s);
      queue?.end();
      queue = undefined;
      // Warm the next stream while the agent works.
      tts.prepare?.();
    };
    return {
      say: (delta) => {
        for (const s of chunker.push(delta)) push(s);
      },
      flush,
      line: (text) => {
        flush();
        push(text);
        flush();
      },
      done: async () => {
        flush();
        await chain;
      },
    };
  }

  private async respond(t: Turn, allowHandoff = false): Promise<'handoff' | void> {
    const { signal } = t.abort;
    const set = t.screens ? await withTimeout(t.screens, this.d.captureTimeoutMs ?? 1500) : undefined;
    const shot = set?.shots[set.pointer];
    const many = set !== undefined && set.shots.length > 1;
    if (signal.aborted || this.turn !== t) return;
    if (t.screens && !shot) this.log('answering without a screenshot');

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
    const addPoint = (x: number, y: number, label: string, screen?: number) => {
      if (!shot || t.points >= maxPoints) return;
      // A point names its screen when there are several; otherwise it's the pointer's.
      const on = many && screen !== undefined ? set.shots.find((s) => s.screen === screen) : shot;
      if (!on) {
        this.log('point on a screen that was not shown', { screen, label });
        return;
      }
      const at = imageToScreen({ x, y }, on);
      if (!at) {
        this.log('point outside the screenshot', { x, y, label, screen });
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
    // Hold back the start of the reply while it could still be the handoff tag.
    let held = '';
    let handoff: boolean | undefined = allowHandoff ? undefined : false;
    const onText = (delta: string) => {
      if (handoff === undefined) {
        held += delta;
        const start = held.trimStart().toUpperCase();
        if (start.length < HANDOFF_TAG.length && HANDOFF_TAG.startsWith(start)) return;
        handoff = start.startsWith(HANDOFF_TAG);
        if (handoff) return;
        delta = held;
        held = '';
      }
      if (handoff) return;
      for (const seg of tags.push(delta)) {
        if (seg.type === 'text') for (const s of chunker.push(seg.text)) emit(s);
        else addPoint(seg.x, seg.y, seg.label, seg.screen);
      }
    };
    const finish = () => {
      if (handoff) return;
      if (held) {
        const rest = held;
        held = '';
        handoff = false;
        onText(rest);
      }
      for (const seg of tags.flush()) {
        if (seg.type === 'text') for (const s of chunker.push(seg.text)) emit(s);
        else addPoint(seg.x, seg.y, seg.label, seg.screen);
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
        system: !shot ? VOICE_CHAT_PROMPT : allowHandoff ? GUIDE_HANDOFF_PROMPT : GUIDE_PROMPT,
        history: this.d.history.messages(),
        user: !shot
          ? t.user
          : many
            ? guideUserTextMulti(set.shots, set.screens, shot.screen, t.user)
            : guideUserText(shot, t.user),
        signal,
        onText: (delta) => {
          if (signal.aborted) return;
          t.marks.firstToken ??= this.now();
          t.reply += delta;
          onText(delta);
        },
      };
      if (many) opts.images = set.shots.map((s) => ({ label: screenLabel(s), data: s.data, mediaType: s.mediaType }));
      else if (shot) opts.image = { data: shot.data, mediaType: shot.mediaType };
      const result = await this.d.llm.stream(opts);
      t.tokens = { input: result.inputTokens, output: result.outputTokens, cacheRead: result.cacheReadTokens };
      finish();
      if (handoff) {
        sentences.end();
        await speaking;
        return signal.aborted || this.turn !== t ? undefined : 'handoff';
      }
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
    if (wasListening && !t.handsFree) this.d.ui.micStop();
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
      mode: t.doMode ? 'do' : t.screen ? 'guide' : 'chat',
      stt: this.d.stt.name,
      tts: t.ttsName,
      model: t.doMode && this.d.agent ? this.d.agent.model() : this.d.llm.model,
      ms,
    };
    if (t.doMode) {
      record.do = {
        outcome: t.doMode.outcome,
        steps: t.doMode.steps.map((st) => {
          const step: NonNullable<TimingRecord['do']>['steps'][number] = {
            llmMs: st.llmMs,
            actionsMs: st.actionsMs,
            actions: st.actions,
            cacheRead: st.cacheReadTokens,
          };
          if (st.firstTextMs !== undefined) step.firstTextMs = st.firstTextMs;
          return step;
        }),
      };
    }
    if (t.tokens) record.tokens = t.tokens;
    if (t.screen) record.screen = t.screen;
    if (t.points) record.points = t.points;
    if (t.error) record.error = t.error;
    this.d.timings.write(record);
    if (t.user && outcome !== 'cancelled' && outcome !== 'empty') {
      const said = t.spoken.join(' ');
      this.d.onTurnLogged?.({
        ts: record.ts,
        mode: record.mode,
        outcome,
        user: t.user,
        reply: outcome === 'interrupted' ? (said ? `${said} …` : '(interrupted)') : toSpeech(t.reply) || said,
      });
    }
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
