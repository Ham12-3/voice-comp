// Do mode: Claude drives the mouse and keyboard through the computer toolset
// (computer_toolset_20260801), following the docs' sampling loop:
//   send history -> Claude narrates and returns tool_use blocks -> run them in
//   order, stop at the first failure -> send every tool_result back -> repeat
//   until Claude stops calling tools, the user stops or pauses it, or a limit.
//
// The history is append-only: thinking blocks are tied to the exact
// conversation before them (preserved thinking), so nothing already sent is
// edited. A request that was cancelled before Claude answered was never part
// of the conversation, so its content goes back into the next one.

import type Anthropic from '@anthropic-ai/sdk';
import type { InputExecutor, ExecAction, MouseButton } from '../control/executor';
import { imageToScreen, screenToImage } from '../screen/coords';
import type { ImageOut, Point, ScreenPort, ScreenShot } from '../screen/types';
import type { AgentStepOptions, AgentStepResult } from './claudeClient';
import { doUserText } from './prompts';

export const NOT_EXECUTED = 'Not executed: an earlier computer action in this turn failed.';
/** Actions that only look, so need no follow-up screenshot. */
const LOOK_ONLY = new Set(['screenshot', 'zoom', 'cursor_position']);

export const NOT_EXECUTED_PAUSED = 'Not executed: the user paused the task before this action.';

export type DoOutcome = 'done' | 'paused' | 'stopped' | 'limit';
export type PauseReason = 'takeover' | 'interrupt' | 'limit' | 'error';
export type DoStatus = 'ready' | 'running' | 'paused' | 'stopped' | 'finished';

export interface DoStepInfo {
  step: number;
  llmMs: number;
  firstTextMs?: number;
  actionsMs: number;
  actions: string[];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface DoLlm {
  step(opts: Pick<AgentStepOptions, 'messages' | 'signal' | 'onText' | 'onBlockEnd'>): Promise<AgentStepResult>;
}

export interface DoTaskDeps {
  llm: DoLlm;
  screen: ScreenPort;
  exec: Pick<InputExecutor, 'run' | 'cursor'>;
  limits: {
    /** Claude turns per run before stopping to ask. */
    maxSteps: number;
    /** Milliseconds per run before stopping to ask. */
    maxMs: number;
    /** Images in one conversation; the API allows 100. */
    maxImages: number;
    /** Wait after actions before the follow-up screenshot. */
    settleMs: number;
  };
  now?: () => number;
}

export interface DoRunIo {
  /** Narration to speak, as it streams. */
  say(delta: string): void;
  /** A block of narration ended; speak what is buffered. */
  flush(): void;
  onAction?(description: string): void;
  onStep?(info: DoStepInfo): void;
}

type ResultBlock = Anthropic.ToolResultBlockParam;
type UserBlock = Anthropic.ContentBlockParam;

export class DoTask {
  private readonly messages: Anthropic.MessageParam[] = [];
  private pending: UserBlock[] = [];
  private shot: ScreenShot;
  private images = 1;
  private steps = 0;
  private statusValue: DoStatus = 'ready';
  private pauseWhy: PauseReason | undefined;
  private stepAbort: AbortController | undefined;
  private execAbort: AbortController | undefined;
  private finishedAt = 0;
  private active: Promise<void> | undefined;
  private readonly now: () => number;

  constructor(
    private readonly d: DoTaskDeps,
    firstShot: ScreenShot,
    request: string,
  ) {
    this.now = d.now ?? (() => Date.now());
    this.shot = firstShot;
    this.pending = [imageBlock(firstShot), { type: 'text', text: doUserText(firstShot, request) }];
  }

  get status(): DoStatus {
    return this.statusValue;
  }

  get pauseReason(): PauseReason | undefined {
    return this.pauseWhy;
  }

  get stepCount(): number {
    return this.steps;
  }

  /** The conversation so far (read-only view, for tests and logs). */
  get history(): readonly Anthropic.MessageParam[] {
    return this.messages;
  }

  /** Finished or paused this long ago (ms); 0 while running. */
  idleFor(): number {
    if (this.statusValue === 'paused') return this.now() - this.finishedAt;
    if (this.statusValue === 'finished') return this.now() - this.finishedAt;
    return 0;
  }

  /** No room for more screenshots: the task cannot go on. */
  get exhausted(): boolean {
    return this.images >= this.d.limits.maxImages;
  }

  /**
   * The user's newest words, sent with the next request, with a screenshot
   * taken as they spoke when it matches the task's display.
   */
  addUserText(text: string, shot?: ScreenShot): void {
    const fits =
      shot && shot.displayId === this.shot.displayId && shot.width === this.shot.width && shot.height === this.shot.height;
    if (shot && fits) {
      this.shot = shot;
      this.images++;
      this.pending.push(imageBlock(shot));
    }
    this.pending.push({ type: 'text', text: `The user said: ${text}${fits ? '\n(Screenshot taken as they spoke.)' : ''}` });
  }

  /**
   * Stop after the current action (interrupt), or at once (takeover: the user
   * grabbed the mouse or keyboard, so the current action is cut short too).
   */
  pause(reason: PauseReason): void {
    if (this.statusValue !== 'running') return;
    this.statusValue = 'paused';
    this.pauseWhy = reason;
    this.finishedAt = this.now();
    this.stepAbort?.abort();
    if (reason === 'takeover') this.execAbort?.abort();
  }

  stop(): void {
    if (this.statusValue === 'stopped') return;
    this.statusValue = 'stopped';
    this.stepAbort?.abort();
    this.execAbort?.abort();
  }

  /**
   * Runs until done, paused, stopped or a limit. A new run waits for the last
   * one to wind down (an interrupted run finishes its current action first).
   */
  async run(io: DoRunIo): Promise<DoOutcome> {
    const previous = this.active;
    let release!: () => void;
    this.active = new Promise<void>((r) => (release = r));
    try {
      await previous;
      return await this.runOnce(io);
    } finally {
      release();
    }
  }

  private async runOnce(io: DoRunIo): Promise<DoOutcome> {
    if (this.statusValue === 'stopped') return 'stopped';
    this.statusValue = 'running';
    this.pauseWhy = undefined;
    this.execAbort = new AbortController();
    const started = this.now();
    let stepsThisRun = 0;

    for (;;) {
      if (this.statusValue !== 'running') return this.outcome();
      if (stepsThisRun >= this.d.limits.maxSteps || this.now() - started > this.d.limits.maxMs) {
        return this.limit();
      }
      if (this.images >= this.d.limits.maxImages) return this.limit();
      if (this.pending.length === 0) {
        // Nothing new to say to Claude.
        this.finish();
        return 'done';
      }

      // Send.
      const userMsg: Anthropic.MessageParam = { role: 'user', content: this.pending };
      this.pending = [];
      this.messages.push(userMsg);
      this.stepAbort = new AbortController();
      const t0 = this.now();
      let firstText: number | undefined;
      let res: AgentStepResult;
      try {
        res = await this.d.llm.step({
          messages: this.messages,
          signal: this.stepAbort.signal,
          onText: (delta) => {
            if (this.statusValue !== 'running') return;
            firstText ??= this.now();
            io.say(delta);
          },
          onBlockEnd: () => io.flush(),
        });
      } catch (err) {
        // Never answered, so not part of the conversation: send it again later.
        this.messages.pop();
        this.pending = [...(userMsg.content as UserBlock[]), ...this.pending];
        if (this.statusValue !== 'running') return this.outcome();
        this.statusValue = 'paused';
        this.pauseWhy = 'error';
        this.finishedAt = this.now();
        throw err;
      }
      io.flush();
      const llmMs = this.now() - t0;
      this.messages.push({ role: 'assistant', content: res.content });
      this.steps++;
      stepsThisRun++;

      const uses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
      if (uses.length === 0 || res.stopReason !== 'tool_use') {
        // Done, or Claude stopped to ask the user something.
        this.finish();
        io.onStep?.(this.stepInfo(llmMs, firstText, t0, 0, [], res));
        return this.outcome();
      }

      const a0 = this.now();
      const descriptions: string[] = [];
      this.pending = await this.runBatch(uses, io, descriptions);
      io.onStep?.(this.stepInfo(llmMs, firstText, t0, this.now() - a0, descriptions, res));
    }
  }

  private outcome(): DoOutcome {
    if (this.statusValue === 'stopped') return 'stopped';
    if (this.statusValue === 'paused') return this.pauseWhy === 'limit' ? 'limit' : 'paused';
    return 'done';
  }

  private limit(): DoOutcome {
    this.statusValue = 'paused';
    this.pauseWhy = 'limit';
    this.finishedAt = this.now();
    return 'limit';
  }

  private finish(): void {
    if (this.statusValue === 'running') this.statusValue = 'finished';
    this.finishedAt = this.now();
  }

  private stepInfo(
    llmMs: number,
    firstText: number | undefined,
    t0: number,
    actionsMs: number,
    actions: string[],
    res: AgentStepResult,
  ): DoStepInfo {
    const info: DoStepInfo = {
      step: this.steps,
      llmMs: Math.round(llmMs),
      actionsMs: Math.round(actionsMs),
      actions,
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
      cacheReadTokens: res.cacheReadTokens,
    };
    if (firstText !== undefined) info.firstTextMs = Math.round(firstText - t0);
    return info;
  }

  /** Runs one turn's actions in order; the first failure skips the rest. */
  private async runBatch(uses: Anthropic.ToolUseBlock[], io: DoRunIo, descriptions: string[]): Promise<UserBlock[]> {
    const results: ResultBlock[] = [];
    let failed = false;
    for (const use of uses) {
      if (failed) {
        results.push(errorResult(use, NOT_EXECUTED));
        continue;
      }
      if (this.statusValue !== 'running') {
        results.push(errorResult(use, NOT_EXECUTED_PAUSED));
        continue;
      }
      try {
        const description = describe(use);
        descriptions.push(description);
        io.onAction?.(description);
        results.push({ type: 'tool_result', tool_use_id: use.id, toolset_name: 'computer', content: await this.execute(use) });
      } catch (err) {
        failed = true;
        results.push(errorResult(use, `Error: ${err instanceof Error ? err.message : String(err)}`));
      }
    }

    // Show Claude the result of the batch without spending a turn on it.
    const last = results[results.length - 1];
    const lastUse = uses[uses.length - 1];
    const endsWithImage = lastUse && (lastUse.name === 'screenshot' || lastUse.name === 'zoom') && !failed;
    const changedScreen = uses.some((u) => !LOOK_ONLY.has(u.name));
    if (last && !last.is_error && !endsWithImage && changedScreen && this.statusValue === 'running') {
      try {
        await sleep(this.d.limits.settleMs);
        const shot = await this.capture();
        last.content = [...asBlocks(last.content), imageBlock(shot)];
      } catch {
        // Claude can ask for a screenshot itself.
      }
    }
    return results;
  }

  private async capture(): Promise<ScreenShot> {
    const shot = await this.d.screen.capture(this.shot.displayId);
    this.images++;
    // Keep the original geometry: all coordinates live in the first screenshot's space.
    if (shot.width !== this.shot.width || shot.height !== this.shot.height) {
      throw new Error('The screen size changed during the task');
    }
    this.shot = shot;
    return shot;
  }

  private async execute(use: Anthropic.ToolUseBlock): Promise<string | Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam>> {
    if (use.toolset_name !== 'computer') throw new Error(`Unknown tool ${use.name}`);
    const input = (use.input ?? {}) as Record<string, unknown>;
    const signal = this.execAbort!.signal;
    const run = (a: ExecAction) => this.d.exec.run(a, signal);

    switch (use.name) {
      case 'screenshot':
        return [imageBlock(await this.capture())];
      case 'zoom': {
        if (!this.d.screen.zoom) throw new Error('Zoom is not available');
        const r = numbers(input['region'], 4, 'region') as [number, number, number, number];
        const img = await this.d.screen.zoom(this.shot, r);
        this.images++;
        return [imageBlock(img)];
      }
      case 'cursor_position': {
        const p = screenToImage(this.d.exec.cursor(), this.shot);
        return p ? `X=${p.x}, Y=${p.y}` : 'The cursor is not on this display.';
      }
      case 'left_click':
      case 'right_click':
      case 'middle_click':
      case 'double_click':
      case 'triple_click': {
        const button: MouseButton = use.name === 'right_click' ? 'right' : use.name === 'middle_click' ? 'middle' : 'left';
        const count = use.name === 'double_click' ? 2 : use.name === 'triple_click' ? 3 : 1;
        const a: ExecAction = { kind: 'click', button, count, modifiers: str(input['text']) };
        if (input['coordinate'] != null) a.at = this.point(input['coordinate']);
        return run(a);
      }
      case 'left_click_drag':
        return run({
          kind: 'drag',
          from: this.point(input['start_coordinate']),
          to: this.point(input['coordinate']),
          modifiers: str(input['text']),
        });
      case 'mouse_move':
        return run({ kind: 'move', at: this.point(input['coordinate']) });
      case 'left_mouse_down':
        return run({ kind: 'mouseDown' });
      case 'left_mouse_up':
        return run({ kind: 'mouseUp' });
      case 'scroll': {
        const direction = input['scroll_direction'];
        if (direction !== 'up' && direction !== 'down' && direction !== 'left' && direction !== 'right') {
          throw new Error('scroll_direction must be up, down, left or right');
        }
        const amount = typeof input['scroll_amount'] === 'number' ? input['scroll_amount'] : 3;
        const a: ExecAction = { kind: 'scroll', direction, amount, modifiers: str(input['text']) };
        if (input['coordinate'] != null) a.at = this.point(input['coordinate']);
        return run(a);
      }
      case 'type': {
        const text = input['text'];
        if (typeof text !== 'string') throw new Error('type needs text');
        return run({ kind: 'type', text });
      }
      case 'key': {
        const text = input['text'];
        if (typeof text !== 'string') throw new Error('key needs text');
        const repeat = typeof input['repeat'] === 'number' ? input['repeat'] : 1;
        return run({ kind: 'key', text, repeat });
      }
      case 'hold_key': {
        const text = input['text'];
        if (typeof text !== 'string') throw new Error('hold_key needs text');
        return run({ kind: 'holdKey', text, seconds: num(input['duration'], 'duration') });
      }
      case 'wait':
        return run({ kind: 'wait', seconds: num(input['duration'], 'duration') });
      default:
        throw new Error(`Unknown computer action ${use.name}`);
    }
  }

  /** Screenshot pixels to a global screen point, or an error Claude can read. */
  private point(v: unknown): Point {
    const [x, y] = numbers(v, 2, 'coordinate') as [number, number];
    const p = imageToScreen({ x, y }, this.shot);
    if (!p) throw new Error(`Coordinate (${x}, ${y}) is outside the ${this.shot.width}x${this.shot.height} screenshot`);
    return p;
  }
}

/** A short, text-only line for logs: never includes screenshots. */
export function describe(use: Anthropic.ToolUseBlock): string {
  const i = (use.input ?? {}) as Record<string, unknown>;
  const parts: string[] = [use.name];
  if (Array.isArray(i['start_coordinate'])) parts.push(`from (${(i['start_coordinate'] as unknown[]).join(', ')})`);
  if (Array.isArray(i['coordinate'])) parts.push(`(${(i['coordinate'] as unknown[]).join(', ')})`);
  if (Array.isArray(i['region'])) parts.push(`[${(i['region'] as unknown[]).join(', ')}]`);
  if (typeof i['text'] === 'string') {
    const t = i['text'];
    parts.push(use.name === 'type' ? `"${t.length > 40 ? `${t.slice(0, 40)}…` : t}"` : t);
  }
  if (typeof i['scroll_direction'] === 'string') parts.push(`${i['scroll_direction']} x${String(i['scroll_amount'] ?? 3)}`);
  if (typeof i['repeat'] === 'number' && i['repeat'] > 1) parts.push(`x${i['repeat']}`);
  if (typeof i['duration'] === 'number') parts.push(`${i['duration']}s`);
  return parts.join(' ');
}

function imageBlock(img: ImageOut): Anthropic.ImageBlockParam {
  return { type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data.toString('base64') } };
}

function errorResult(use: Anthropic.ToolUseBlock, text: string): ResultBlock {
  return { type: 'tool_result', tool_use_id: use.id, toolset_name: 'computer', is_error: true, content: text };
}

function asBlocks(content: ResultBlock['content']): Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam> {
  if (content === undefined) return [];
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return content.filter((b): b is Anthropic.TextBlockParam | Anthropic.ImageBlockParam => b.type === 'text' || b.type === 'image');
}

function numbers(v: unknown, n: number, name: string): number[] {
  if (!Array.isArray(v) || v.length !== n || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) {
    throw new Error(`${name} must be ${n} numbers`);
  }
  return v as number[];
}

function num(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${name} must be a number`);
  return v;
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
