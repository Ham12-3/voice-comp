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
//
// Safety (M4): Claude calls request_confirmation before risky steps, and the
// SafetyGate checks every action as a backup. Either one pauses the batch at
// that action until the user answers; a yes carries on from there.

import type Anthropic from '@anthropic-ai/sdk';
import type { InputExecutor, ExecAction, MouseButton } from '../control/executor';
import type { GateAction, GateDecision, SafetyGate } from '../control/safetyGate';
import { imageToScreen, screenToImage } from '../screen/coords';
import type { ImageOut, Point, ScreenInfo, ScreenPort, ScreenShot } from '../screen/types';
import type { AgentStepOptions, AgentStepResult } from './claudeClient';
import { doUserText } from './prompts';

export const NOT_EXECUTED = 'Not executed: an earlier computer action in this turn failed.';
/** Actions that only look, so need no follow-up screenshot. */
const LOOK_ONLY = new Set(['screenshot', 'zoom', 'cursor_position', 'switch_display']);

export const NOT_EXECUTED_PAUSED = 'Not executed: the user paused the task before this action.';
export const NOT_EXECUTED_DECLINED = 'Not executed: the user did not approve an earlier step in this turn.';
export const CONFIRM_TOOL = 'request_confirmation';
export const SWITCH_TOOL = 'switch_display';

/** Do mode with several screens: move to another one. */
export const SWITCH_DISPLAY_TOOL_DEF: Anthropic.Tool = {
  name: SWITCH_TOOL,
  description:
    'Work on another of the user\'s screens. The result is a screenshot of that screen, and from then on every computer action and coordinate applies to it, in that screenshot\'s pixel space.',
  input_schema: {
    type: 'object',
    properties: {
      screen: { type: 'integer', description: 'The screen number, as listed at the start of the task (1 is the left-most).' },
    },
    required: ['screen'],
    additionalProperties: false,
  },
  strict: true,
};



export type DoOutcome = 'done' | 'paused' | 'stopped' | 'limit' | 'confirm';
export type PauseReason = 'takeover' | 'interrupt' | 'limit' | 'error' | 'confirm';

/** A step waiting for the user's yes. */
export interface PendingConfirmation {
  summary: string;
  /** Claude asked (tool), or the safety check caught it (gate). */
  via: 'tool' | 'gate';
}

/** Something the safety layer did, for the action log. */
export interface SafetyEvent {
  kind: 'confirm' | 'approved' | 'declined' | 'blocked';
  text: string;
}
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
  step(opts: Pick<AgentStepOptions, 'messages' | 'signal' | 'onText' | 'onBlockEnd' | 'tools'>): Promise<AgentStepResult>;
}

export interface DoTaskDeps {
  llm: DoLlm;
  screen: ScreenPort;
  exec: Pick<InputExecutor, 'run' | 'cursor'>;
  /** The agent moved to another display (switch_display), for the overlay. */
  onDisplay?(displayId: number): void;
  /** Checks every action before it runs (M4). */
  gate?: Pick<SafetyGate, 'check'>;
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
  onSafety?(event: SafetyEvent): void;
}

/** A turn's actions, which may stop part way for a confirmation. */
interface Batch {
  uses: Anthropic.ToolUseBlock[];
  results: ResultBlock[];
  next: number;
  failed: boolean;
  declined: boolean;
  /** Indexes the user approved (gate) or answered (tool). */
  answers: Map<number, { approved: boolean; words: string }>;
  narration: string;
  descriptions: string[];
  info: Omit<DoStepInfo, 'actionsMs' | 'actions'>;
  actionsMs: number;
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
  private batch: Batch | undefined;
  private confirmation: PendingConfirmation | undefined;
  /** A yes to request_confirmation also covers the next risky action. */
  private approvedAhead = 0;
  /** Where the agent last clicked, in screenshot pixels (for the field check). */
  private lastClick: Point | undefined;
  private readonly now: () => number;

  /** The user's screens when there are several (switch_display), else empty. */
  private readonly screens: ScreenInfo[];

  constructor(
    private readonly d: DoTaskDeps,
    firstShot: ScreenShot,
    request: string,
    screens: ScreenInfo[] = [],
  ) {
    this.now = d.now ?? (() => Date.now());
    this.shot = firstShot;
    // Fixed for the whole task, so the tool list never changes (prompt caching).
    this.screens = screens.length > 1 && firstShot.screen !== undefined ? screens : [];
    this.pending = [imageBlock(firstShot), { type: 'text', text: doUserText(firstShot, request, this.screens) }];
  }

  /** The screen the agent is working on, when there are several. */
  get screenNumber(): number | undefined {
    return this.shot.screen;
  }

  /** The display the agent is working on. */
  get displayId(): number {
    return this.shot.displayId;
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

  /** The step waiting for the user's yes, if any. */
  get pendingConfirmation(): PendingConfirmation | undefined {
    return this.confirmation;
  }

  /**
   * The user's answer to a pending confirmation. Run again afterwards: a yes
   * carries on with the batch, a no tells Claude what the user said.
   */
  answer(approved: boolean, words: string): void {
    const b = this.batch;
    const c = this.confirmation;
    if (!b || !c) return;
    b.answers.set(b.next, { approved, words });
    this.confirmation = undefined;
  }

  /** No room for more screenshots: the task cannot go on. */
  get exhausted(): boolean {
    return this.images >= this.d.limits.maxImages;
  }

  /**
   * The user's newest words, sent with the next request, with a screenshot
   * taken as they spoke when it matches the task's display.
   */
  addUserText(text: string, shots?: ScreenShot | ScreenShot[]): void {
    const list = Array.isArray(shots) ? shots : shots ? [shots] : [];
    const shot = list.find((s) => s.displayId === this.shot.displayId);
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
    this.confirmation = undefined;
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
      if (this.batch) {
        // Run (or carry on with) the current turn's actions.
        const b = this.batch;
        const a0 = this.now();
        const done = await this.runBatch(b, io);
        b.actionsMs += this.now() - a0;
        if (!done) {
          if (this.statusValue !== 'running') return this.outcome();
          this.statusValue = 'paused';
          this.pauseWhy = 'confirm';
          this.finishedAt = this.now();
          return 'confirm';
        }
        this.batch = undefined;
        this.pending = [...b.results, ...this.pending];
        io.onStep?.({ ...b.info, actionsMs: Math.round(b.actionsMs), actions: b.descriptions });
        continue;
      }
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
      let narration = '';
      let res: AgentStepResult;
      try {
        res = await this.d.llm.step({
          ...(this.screens.length > 1 ? { tools: [SWITCH_DISPLAY_TOOL_DEF] } : {}),
          messages: this.messages,
          signal: this.stepAbort.signal,
          onText: (delta) => {
            if (this.statusValue !== 'running') return;
            firstText ??= this.now();
            narration += delta;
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
      if (this.approvedAhead > 0) this.approvedAhead--; // a yes covers this turn and the next
      this.batch = {
        uses,
        results: [],
        next: 0,
        failed: false,
        declined: false,
        answers: new Map(),
        narration,
        descriptions: [],
        info: this.stepInfo(llmMs, firstText, t0, 0, [], res),
        actionsMs: 0,
      };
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

  /**
   * Runs a turn's actions in order from where it left off; the first failure
   * skips the rest. Returns false when it stops to wait for a confirmation.
   */
  private async runBatch(b: Batch, io: DoRunIo): Promise<boolean> {
    for (; b.next < b.uses.length; b.next++) {
      const use = b.uses[b.next]!;
      if (b.failed) {
        b.results.push(errorResult(use, NOT_EXECUTED));
        continue;
      }
      if (b.declined) {
        b.results.push(errorResult(use, NOT_EXECUTED_DECLINED));
        continue;
      }
      if (this.statusValue !== 'running') {
        b.results.push(errorResult(use, NOT_EXECUTED_PAUSED));
        continue;
      }
      const answer = b.answers.get(b.next);

      if (use.name === CONFIRM_TOOL && use.toolset_name !== 'computer') {
        const summary = confirmSummary(use);
        if (!answer) {
          this.confirmation = { summary, via: 'tool' };
          io.onSafety?.({ kind: 'confirm', text: summary });
          return false;
        }
        io.onSafety?.({ kind: answer.approved ? 'approved' : 'declined', text: `${summary} (user said: ${answer.words})` });
        if (answer.approved) this.approvedAhead = 2;
        else b.declined = true;
        b.results.push({
          type: 'tool_result',
          tool_use_id: use.id,
          content: answer.approved
            ? `The user approved. They said: "${answer.words}". Go ahead with exactly this step.`
            : `The user did not approve. They said: "${answer.words}". Do not do this step; follow what they said.`,
        });
        continue;
      }

      if (use.name === SWITCH_TOOL && use.toolset_name !== 'computer') {
        try {
          b.descriptions.push(describe(use));
          io.onAction?.(describe(use));
          b.results.push({ type: 'tool_result', tool_use_id: use.id, content: await this.switchDisplay(use) });
        } catch (err) {
          b.failed = true;
          b.results.push(errorResult(use, `Error: ${err instanceof Error ? err.message : String(err)}`));
        }
        continue;
      }

      try {
        // The safety check, unless the user already approved this action.
        if (!answer && this.d.gate) {
          const decision = await this.d.gate.check(gateAction(use, this.shot), {
            shot: this.shot,
            narration: b.narration,
            lastClick: this.lastClick,
          });
          const stop = this.applyGate(decision, use, io);
          if (stop === 'wait') return false;
        } else if (answer && !answer.approved) {
          io.onSafety?.({ kind: 'declined', text: `${describe(use)} (user said: ${answer.words})` });
          b.declined = true;
          b.results.push(errorResult(use, `Not executed: the user did not approve this action. They said: "${answer.words}".`));
          continue;
        } else if (answer) {
          io.onSafety?.({ kind: 'approved', text: `${describe(use)} (user said: ${answer.words})` });
        }

        const description = describe(use);
        b.descriptions.push(description);
        io.onAction?.(description);
        b.results.push({ type: 'tool_result', tool_use_id: use.id, toolset_name: 'computer', content: await this.execute(use) });
      } catch (err) {
        b.failed = true;
        b.results.push(errorResult(use, `Error: ${err instanceof Error ? err.message : String(err)}`));
      }
    }

    // Show Claude the result of the batch without spending a turn on it.
    const last = b.results[b.results.length - 1];
    const lastUse = b.uses[b.uses.length - 1];
    const endsWithImage = lastUse && (lastUse.name === 'screenshot' || lastUse.name === 'zoom') && !b.failed;
    const changedScreen = b.uses.some((u) => !LOOK_ONLY.has(u.name) && u.name !== CONFIRM_TOOL);
    if (last && !last.is_error && !endsWithImage && changedScreen && this.statusValue === 'running') {
      try {
        await sleep(this.d.limits.settleMs);
        const shot = await this.capture();
        last.content = [...asBlocks(last.content), imageBlock(shot)];
      } catch {
        // Claude can ask for a screenshot itself.
      }
    }
    return true;
  }

  /** Acts on the gate's decision: throws to block, 'wait' to ask the user. */
  private applyGate(decision: GateDecision, use: Anthropic.ToolUseBlock, io: DoRunIo): 'go' | 'wait' {
    if (decision.kind === 'allow') return 'go';
    if (decision.kind === 'block') {
      io.onSafety?.({ kind: 'blocked', text: `${describe(use)}: ${decision.reason}` });
      throw new Error(`Blocked by a safety rule. ${decision.reason} Stop and ask the user to do it.`);
    }
    if (this.approvedAhead > 0) {
      // Claude already asked and the user said yes.
      this.approvedAhead = 0;
      io.onSafety?.({ kind: 'approved', text: `${describe(use)} (covered by the user's earlier yes)` });
      return 'go';
    }
    this.confirmation = { summary: decision.summary, via: 'gate' };
    io.onSafety?.({ kind: 'confirm', text: `${describe(use)}: ${decision.summary}` });
    return 'wait';
  }

  /** switch_display: from now on, work on another screen. */
  private async switchDisplay(use: Anthropic.ToolUseBlock): Promise<Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam>> {
    const n = (use.input as { screen?: unknown } | undefined)?.screen;
    const target = this.screens.find((s) => s.number === n);
    if (!target) {
      const list = this.screens.map((s) => s.number).join(', ');
      throw new Error(`There is no screen ${String(n)}. The screens are ${list || 'not available'}.`);
    }
    const shot = await this.d.screen.capture(target.displayId);
    this.images++;
    if (shot.screen === undefined) shot.screen = target.number;
    this.shot = shot;
    this.lastClick = undefined;
    this.d.onDisplay?.(shot.displayId);
    return [
      {
        type: 'text',
        text: `Now on screen ${target.number}. Screenshots are ${shot.width}x${shot.height} pixels, and all coordinates are now in this screen's screenshot.`,
      },
      imageBlock(shot),
    ];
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
        if (input['coordinate'] != null) {
          a.at = this.point(input['coordinate']);
          const [x, y] = input['coordinate'] as [number, number];
          this.lastClick = { x, y };
        }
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

/** What the safety gate needs to know about an action. */
function gateAction(use: Anthropic.ToolUseBlock, shot: ScreenShot): GateAction {
  const i = (use.input ?? {}) as Record<string, unknown>;
  switch (use.name) {
    case 'left_click':
    case 'double_click':
    case 'triple_click': {
      const c = i['coordinate'];
      const ok = Array.isArray(c) && c.length === 2 && c.every((v) => typeof v === 'number');
      const at = ok ? { x: c[0] as number, y: c[1] as number } : undefined;
      return at && at.x >= 0 && at.y >= 0 && at.x <= shot.width && at.y <= shot.height
        ? { kind: 'click', at, name: use.name }
        : { kind: 'click', name: use.name };
    }
    case 'key':
      return typeof i['text'] === 'string' ? { kind: 'key', text: i['text'] } : { kind: 'other' };
    case 'type':
      return typeof i['text'] === 'string' ? { kind: 'type', text: i['text'] } : { kind: 'other' };
    default:
      return { kind: 'other' };
  }
}

function confirmSummary(use: Anthropic.ToolUseBlock): string {
  const s = (use.input as { summary?: unknown } | null)?.summary;
  return typeof s === 'string' && s.trim() ? s.trim().slice(0, 200) : 'I am about to take a step that needs your OK';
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
