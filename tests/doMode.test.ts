import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { withCacheMarkers, type AgentStepResult } from '../src/main/agent/claudeClient';
import { DoTask, NOT_EXECUTED, NOT_EXECUTED_PAUSED, describe as describeUse, type DoLlm, type DoTaskDeps } from '../src/main/agent/doMode';
import { routeRequest } from '../src/main/agent/router';
import type { ExecAction } from '../src/main/control/executor';
import type { ImageOut, ScreenPort, ScreenShot } from '../src/main/screen/types';

// ---------- fakes ----------

const SHOT: ScreenShot = {
  data: Buffer.from('png'),
  mediaType: 'image/png',
  width: 1280,
  height: 720,
  displayId: 7,
  bounds: { x: 100, y: 0, width: 1920, height: 1080 },
  scale: 1280 / 1920,
  captureMs: 40,
};

let ids = 0;
function use(name: string, input: Record<string, unknown> = {}): Anthropic.ContentBlock {
  return { type: 'tool_use', id: `toolu_${++ids}`, name, input, toolset_name: 'computer' } as unknown as Anthropic.ContentBlock;
}
function text(t: string): Anthropic.ContentBlock {
  return { type: 'text', text: t, citations: null } as Anthropic.ContentBlock;
}
function reply(content: Anthropic.ContentBlock[], stopReason = 'tool_use'): AgentStepResult {
  return { content, stopReason, inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, cacheWriteTokens: 0 };
}

class ScriptedLlm implements DoLlm {
  calls: Anthropic.MessageParam[][] = [];
  /** Wait on this before answering step N (0-based). */
  gates = new Map<number, Promise<void>>();
  error: Error | undefined;
  constructor(public script: AgentStepResult[]) {}
  async step(o: Parameters<DoLlm['step']>[0]): Promise<AgentStepResult> {
    const n = this.calls.length;
    // Copy what was sent, since history keeps growing.
    this.calls.push(
      o.messages.map((m) => ({ ...m, content: Array.isArray(m.content) ? [...m.content] : m.content }) as Anthropic.MessageParam),
    );
    const gate = this.gates.get(n);
    if (gate) {
      await Promise.race([
        gate,
        new Promise<void>((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted')))),
      ]);
    }
    if (this.error) throw this.error;
    const r = this.script[n] ?? reply([text('All done.')], 'end_turn');
    for (const b of r.content) if (b.type === 'text') o.onText(b.text);
    o.onBlockEnd?.();
    return r;
  }
}

class FakeScreen implements ScreenPort {
  captures: Array<number | undefined> = [];
  available() {
    return true;
  }
  async capture(displayId?: number): Promise<ScreenShot> {
    this.captures.push(displayId);
    return { ...SHOT, data: Buffer.from(`shot${this.captures.length}`) };
  }
  async zoom(_shot: ScreenShot, region: [number, number, number, number]): Promise<ImageOut> {
    return { data: Buffer.from(`zoom:${region.join(',')}`), mediaType: 'image/png', width: 1280, height: 720 };
  }
}

class FakeExec {
  actions: ExecAction[] = [];
  failOn: string | undefined;
  /** Resolve to let the current action finish. */
  hold: Promise<void> | undefined;
  async run(a: ExecAction, signal: AbortSignal): Promise<string> {
    this.actions.push(a);
    if (this.hold) {
      await Promise.race([
        this.hold,
        new Promise<void>((_, rej) => signal.addEventListener('abort', () => rej(new Error('Stopped by the user.')))),
      ]);
    }
    if (a.kind === this.failOn) throw new Error(`${a.kind} broke`);
    return 'OK';
  }
  cursor() {
    return { x: 100 + 960, y: 540 };
  }
}

function setup(script: AgentStepResult[], limits: Partial<DoTaskDeps['limits']> = {}) {
  const llm = new ScriptedLlm(script);
  const screen = new FakeScreen();
  const exec = new FakeExec();
  let now = 0;
  const task = new DoTask(
    {
      llm,
      screen,
      exec,
      limits: { maxSteps: 40, maxMs: 300_000, maxImages: 80, settleMs: 0, ...limits },
      now: () => now,
    },
    SHOT,
    'Open TextEdit and type hello world',
  );
  const said: string[] = [];
  const actions: string[] = [];
  const io = { say: (d: string) => said.push(d), flush: () => undefined, onAction: (a: string) => actions.push(a) };
  return { task, llm, screen, exec, said, actions, io, advance: (ms: number) => (now += ms) };
}

function results(msg: Anthropic.MessageParam | undefined): Anthropic.ToolResultBlockParam[] {
  if (!msg || typeof msg.content === 'string') return [];
  const blocks = msg.content as Anthropic.ContentBlockParam[];
  return blocks.filter((b) => b.type === 'tool_result') as Anthropic.ToolResultBlockParam[];
}

// ---------- DoTask ----------

describe('DoTask', () => {
  it('sends the screenshot and request, runs actions in order and loops until Claude stops', async () => {
    const { task, llm, exec, said, io } = setup([
      reply([text('Opening TextEdit now.'), use('key', { text: 'super+space' }), use('type', { text: 'TextEdit' }), use('key', { text: 'Return' })]),
      reply([text('Typing hello world.'), use('type', { text: 'hello world' })]),
      reply([text('Done, I typed hello world.')], 'end_turn'),
    ]);
    expect(await task.run(io)).toBe('done');
    expect(task.status).toBe('finished');
    expect(said.join('')).toContain('Opening TextEdit now.');
    expect(exec.actions.map((a) => a.kind)).toEqual(['key', 'type', 'key', 'type']);

    // First request: image then the request text with the pixel size.
    const first = llm.calls[0]![0]!;
    const blocks = first.content as Anthropic.ContentBlockParam[];
    expect(blocks[0]?.type).toBe('image');
    expect((blocks[1] as Anthropic.TextBlockParam).text).toContain('1280x720');
    expect((blocks[1] as Anthropic.TextBlockParam).text).toContain('Open TextEdit');

    // One tool_result per tool_use, matched by id, with the toolset name.
    const second = llm.calls[1]!;
    const res = results(second.at(-1));
    expect(res).toHaveLength(3);
    const toolUses = (second.at(-2)!.content as Anthropic.ContentBlock[]).filter((b) => b.type === 'tool_use');
    expect(res.map((r) => r.tool_use_id)).toEqual(toolUses.map((u) => (u as Anthropic.ToolUseBlock).id));
    expect(res.every((r) => r.toolset_name === 'computer' && !r.is_error)).toBe(true);
  });

  it('attaches a screenshot to the last result of a batch that did not end with one', async () => {
    const { task, llm, screen, io } = setup([reply([use('left_click', { coordinate: [640, 360] })])]);
    await task.run(io);
    const last = results(llm.calls[1]!.at(-1))[0]!;
    expect(Array.isArray(last.content)).toBe(true);
    expect((last.content as Anthropic.ContentBlockParam[]).map((b) => b.type)).toEqual(['text', 'image']);
    // Captures stay on the task's display.
    expect(screen.captures).toEqual([7]);
  });

  it('maps screenshot coordinates to screen points', async () => {
    const { task, exec, io } = setup([reply([use('left_click', { coordinate: [640, 360] }), use('screenshot')])]);
    await task.run(io);
    expect(exec.actions[0]).toEqual({ kind: 'click', button: 'left', count: 1, modifiers: null, at: { x: 100 + 960, y: 540 } });
  });

  it('stops a batch at the first failure and marks the rest not executed', async () => {
    const { task, llm, exec, io } = setup([
      reply([use('key', { text: 'super+space' }), use('type', { text: 'x' }), use('key', { text: 'Return' })]),
    ]);
    exec.failOn = 'type';
    await task.run(io);
    const res = results(llm.calls[1]!.at(-1));
    expect(res.map((r) => r.is_error ?? false)).toEqual([false, true, true]);
    expect(res[1]?.content).toBe('Error: type broke');
    expect(res[2]?.content).toBe(NOT_EXECUTED);
    expect(exec.actions).toHaveLength(2);
  });

  it('returns errors Claude can act on for bad input', async () => {
    const { task, llm, io } = setup([
      reply([use('left_click', { coordinate: [5000, 10] })]),
      reply([use('scroll', { scroll_direction: 'sideways' })]),
      reply([use('zoom', { region: [1, 2] })]),
    ]);
    await task.run(io);
    expect(results(llm.calls[1]!.at(-1))[0]?.content).toMatch(/outside the 1280x720 screenshot/);
    expect(results(llm.calls[2]!.at(-1))[0]?.content).toMatch(/scroll_direction must be/);
    expect(results(llm.calls[3]!.at(-1))[0]?.content).toMatch(/region must be 4 numbers/);
  });

  it('answers screenshot, zoom and cursor_position', async () => {
    const { task, llm, io } = setup([
      reply([use('screenshot'), use('zoom', { region: [0, 0, 320, 180] }), use('cursor_position')]),
    ]);
    await task.run(io);
    const res = results(llm.calls[1]!.at(-1));
    expect((res[0]?.content as Anthropic.ContentBlockParam[])[0]?.type).toBe('image');
    const zoom = (res[1]?.content as Anthropic.ImageBlockParam[])[0]!;
    expect(Buffer.from((zoom.source as Anthropic.Base64ImageSource).data, 'base64').toString()).toBe('zoom:0,0,320,180');
    // The cursor is at the screen centre: (640, 360) in screenshot pixels.
    expect(res[2]?.content).toBe('X=640, Y=360');
  });

  it('keeps history append-only: every request starts with the one before', async () => {
    const { task, llm, io } = setup([reply([use('key', { text: 'a' })]), reply([use('key', { text: 'b' })])]);
    await task.run(io);
    expect(llm.calls[1]!.slice(0, llm.calls[0]!.length)).toEqual(llm.calls[0]);
    expect(llm.calls[2]!.slice(0, llm.calls[1]!.length)).toEqual(llm.calls[1]);
  });

  it('pauses on interrupt after the current action and continues with the user words', async () => {
    const { task, llm, exec, io } = setup([
      reply([use('type', { text: 'hello' }), use('key', { text: 'Return' })]),
      reply([text('Okay, making it shorter.')], 'end_turn'),
    ]);
    let let_go!: () => void;
    exec.hold = new Promise((r) => (let_go = r));
    const run = task.run(io);
    await new Promise((r) => setTimeout(r, 0));
    task.pause('interrupt');
    let_go();
    expect(await run).toBe('paused');
    // The current action finished; the next one was not run.
    expect(exec.actions.map((a) => a.kind)).toEqual(['type']);

    exec.hold = undefined;
    task.addUserText('Also make the subject line shorter');
    expect(await task.run(io)).toBe('done');
    const sent = llm.calls[1]!.at(-1)!.content as Anthropic.ContentBlockParam[];
    const res = sent.filter((b) => b.type === 'tool_result') as Anthropic.ToolResultBlockParam[];
    expect(res.map((r) => r.is_error ?? false)).toEqual([false, true]);
    expect(res[1]?.content).toBe(NOT_EXECUTED_PAUSED);
    expect((sent.at(-1) as Anthropic.TextBlockParam).text).toBe('The user said: Also make the subject line shorter');
  });

  it('cuts the current action short on takeover', async () => {
    const { task, exec, io } = setup([reply([use('type', { text: 'a long text' }), use('key', { text: 'Return' })])]);
    exec.hold = new Promise(() => undefined); // never finishes on its own
    const run = task.run(io);
    await new Promise((r) => setTimeout(r, 0));
    task.pause('takeover');
    expect(await run).toBe('paused');
    expect(task.pauseReason).toBe('takeover');
    expect(exec.actions).toHaveLength(1);
  });

  it('resends a request that was cancelled before Claude answered', async () => {
    const { task, llm, io } = setup([reply([text('Hi.')], 'end_turn')]);
    llm.gates.set(0, new Promise(() => undefined));
    const run = task.run(io);
    await new Promise((r) => setTimeout(r, 0));
    task.pause('interrupt');
    expect(await run).toBe('paused');
    expect(task.history).toHaveLength(0);

    llm.gates.clear();
    task.addUserText('go on');
    await task.run(io);
    const first = llm.calls[1]![0]!.content as Anthropic.ContentBlockParam[];
    expect(first.map((b) => b.type)).toEqual(['image', 'text', 'text']);
  });

  it('a second run waits for an interrupted run to wind down', async () => {
    const { task, exec, io } = setup([
      reply([use('type', { text: 'one' }), use('type', { text: 'two' })]),
      reply([text('Done.')], 'end_turn'),
    ]);
    let let_go!: () => void;
    exec.hold = new Promise((r) => (let_go = r));
    const first = task.run(io);
    await new Promise((r) => setTimeout(r, 0));
    task.pause('interrupt');
    task.addUserText('continue');
    const second = task.run(io);
    let_go();
    expect(await first).toBe('paused');
    expect(await second).toBe('done');
    // "two" never ran: the first run stopped after "one".
    expect(exec.actions.map((a) => (a as { text: string }).text)).toEqual(['one']);
  });

  it('stops at the step limit and can go on', async () => {
    const loop = Array.from({ length: 5 }, () => reply([use('key', { text: 'Down' })]));
    const { task, io } = setup(loop, { maxSteps: 2 });
    expect(await task.run(io)).toBe('limit');
    expect(task.stepCount).toBe(2);
    expect(task.status).toBe('paused');
    expect(await task.run(io)).toBe('limit');
    expect(task.stepCount).toBe(4);
  });

  it('stops at the time limit', async () => {
    const { task, io, advance } = setup(Array.from({ length: 5 }, () => reply([use('key', { text: 'Down' })])), {
      maxMs: 1000,
    });
    const io2 = { ...io, onAction: () => void advance(600) };
    expect(await task.run(io2)).toBe('limit');
    expect(task.stepCount).toBe(2);
  });

  it('stop ends it for good', async () => {
    const { task, exec, io } = setup([reply([use('type', { text: 'x' })])]);
    exec.hold = new Promise(() => undefined);
    const run = task.run(io);
    await new Promise((r) => setTimeout(r, 0));
    task.stop();
    expect(await run).toBe('stopped');
    expect(await task.run(io)).toBe('stopped');
  });

  it('pauses with the error when Claude fails, and can be retried', async () => {
    const { task, llm, io } = setup([reply([text('Back.')], 'end_turn')]);
    llm.error = new Error('overloaded');
    await expect(task.run(io)).rejects.toThrow('overloaded');
    expect(task.status).toBe('paused');
    expect(task.pauseReason).toBe('error');
    llm.error = undefined;
    expect(await task.run(io)).toBe('done');
  });

  it('describes actions as text only', () => {
    expect(describeUse(use('left_click', { coordinate: [10, 20] }) as Anthropic.ToolUseBlock)).toBe('left_click (10, 20)');
    expect(describeUse(use('type', { text: 'x'.repeat(60) }) as Anthropic.ToolUseBlock)).toMatch(/^type "x{40}…"$/);
    expect(describeUse(use('scroll', { scroll_direction: 'down', scroll_amount: 5 }) as Anthropic.ToolUseBlock)).toBe(
      'scroll down x5',
    );
  });
});

// ---------- caching ----------

describe('withCacheMarkers', () => {
  it('marks the last block of the latest three user messages without changing the originals', () => {
    const msgs: Anthropic.MessageParam[] = [];
    for (let i = 0; i < 5; i++) {
      msgs.push({ role: 'user', content: [{ type: 'text', text: `u${i}` }] });
      msgs.push({ role: 'assistant', content: [{ type: 'text', text: `a${i}` }] });
    }
    const out = withCacheMarkers(msgs);
    const marked = out
      .map((m, i) => (Array.isArray(m.content) && 'cache_control' in (m.content.at(-1) ?? {}) ? i : -1))
      .filter((i) => i >= 0);
    expect(marked).toEqual([4, 6, 8]);
    expect(JSON.stringify(msgs)).not.toContain('cache_control');
  });
});

// ---------- routing ----------

describe('routeRequest', () => {
  it('sends "show me" and questions to Guide, and requests to act to Do', () => {
    expect(routeRequest('Show me how to change my wallpaper', 'auto', 'none')).toBe('guide');
    expect(routeRequest('Where do I change my wallpaper?', 'auto', 'none')).toBe('guide');
    expect(routeRequest('What is this button?', 'auto', 'none')).toBe('guide');
    expect(routeRequest('Open TextEdit, make a new document and type hello world.', 'auto', 'none')).toBe('do');
    expect(routeRequest('Can you open Safari for me?', 'auto', 'none')).toBe('do');
    expect(routeRequest('Do this for me', 'auto', 'none')).toBe('do');
    expect(routeRequest('Please type my address', 'auto', 'none')).toBe('do');
  });

  it('hears a request to act however it is phrased', () => {
    for (const said of [
      'Um, open TextEdit and type hello world.',
      'Hey buddy, open TextEdit.',
      'So, open text edit, make a new document and type hello world.',
      'Okay so open TextEdit.',
      'I want you to open TextEdit and type hello world.',
      "I'd like you to click the wallpaper button.",
      'Could you go and open Safari?',
      "Let's open Notes.",
      'Go and click the blue button.',
      'Change my wallpaper to the blue one.',
      'Turn on dark mode.',
    ]) {
      expect(routeRequest(said, 'auto', 'none'), said).toBe('do');
    }
  });

  it('keeps questions and how-to requests in Guide', () => {
    for (const said of [
      'How do I change my wallpaper?',
      'Show me how to open TextEdit.',
      'Help me understand this page.',
      'Where can I find the wallpaper setting?',
      'Explain what this button does.',
      'I want to know what this icon is.',
    ]) {
      expect(routeRequest(said, 'auto', 'none'), said).toBe('guide');
    }
  });

  it('respects a forced mode', () => {
    expect(routeRequest('Open TextEdit', 'guide', 'none')).toBe('guide');
    expect(routeRequest('Where is the wallpaper setting?', 'do', 'none')).toBe('do');
  });

  it('sends follow-ups to a paused or waiting task, and stop words stop it', () => {
    expect(routeRequest('yes', 'auto', 'awaiting')).toBe('continue');
    expect(routeRequest('Continue', 'auto', 'paused')).toBe('continue');
    expect(routeRequest('Also make the subject line shorter', 'auto', 'paused')).toBe('continue');
    expect(routeRequest('stop', 'auto', 'paused')).toBe('stop');
    expect(routeRequest('Okay, cancel that.', 'auto', 'awaiting')).toBe('stop');
    expect(routeRequest('Where is the save button?', 'auto', 'paused')).toBe('guide');
    expect(routeRequest('stop', 'auto', 'none')).toBe('guide');
  });
});
