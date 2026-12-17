import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import type { AgentStepResult } from '../src/main/agent/claudeClient';
import { DoTask, SWITCH_TOOL, type DoLlm } from '../src/main/agent/doMode';
import { parseTag } from '../src/main/agent/pointTags';
import { doUserText, guideUserTextMulti } from '../src/main/agent/prompts';
import type { ExecAction } from '../src/main/control/executor';
import { describeScreens, numberScreens, pickScreens, screenAt, screenPositions } from '../src/main/screen/screens';
import type { ScreenInfo, ScreenPort, ScreenShot } from '../src/main/screen/types';

// Two 1920x1080 screens side by side; the right one was set up first (id 1).
const LEFT = { id: 2, bounds: { x: -1920, y: 0, width: 1920, height: 1080 } };
const RIGHT = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };

describe('numbering screens', () => {
  it('numbers left to right, then top to bottom', () => {
    const s = numberScreens([RIGHT, LEFT]);
    expect(s.map((x) => [x.number, x.displayId])).toEqual([
      [1, 2],
      [2, 1],
    ]);
    const stacked = numberScreens([
      { id: 5, bounds: { x: 0, y: 1080, width: 1920, height: 1080 } },
      { id: 6, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    ]);
    expect(stacked.map((x) => x.displayId)).toEqual([6, 5]);
  });

  it('finds the screen under a point, or the nearest one', () => {
    const s = numberScreens([RIGHT, LEFT]);
    expect(screenAt(s, { x: -10, y: 10 })?.number).toBe(1);
    expect(screenAt(s, { x: 10, y: 10 })?.number).toBe(2);
    expect(screenAt(s, { x: 5000, y: 10 })?.number).toBe(2);
  });

  it('keeps the pointer screen when there are too many', () => {
    const many = numberScreens([0, 1, 2, 3].map((i) => ({ id: 10 + i, bounds: { x: i * 1000, y: 0, width: 1000, height: 800 } })));
    expect(pickScreens(many, 13, 3).map((s) => s.number)).toEqual([1, 2, 4]);
    expect(pickScreens(many, 11, 3).map((s) => s.number)).toEqual([1, 2, 3]);
    expect(pickScreens(many.slice(0, 2), 11, 3)).toHaveLength(2);
  });

  it('describes where each screen is', () => {
    expect([...screenPositions(numberScreens([RIGHT, LEFT])).values()]).toEqual(['on the left', 'on the right']);
    const stacked = numberScreens([
      { id: 5, bounds: { x: 0, y: 1080, width: 1920, height: 1080 } },
      { id: 6, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    ]);
    expect([...screenPositions(stacked).values()]).toEqual(['at the top', 'at the bottom']);
    const three = numberScreens([0, 1, 2].map((i) => ({ id: i, bounds: { x: i * 1920, y: 0, width: 1920, height: 1080 } })));
    expect([...screenPositions(three).values()]).toEqual(['on the left', 'in the middle', 'on the right']);
    const grid = numberScreens([
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
      { id: 3, bounds: { x: 0, y: 1080, width: 1920, height: 1080 } },
    ]);
    expect(screenPositions(grid).get(1)).toBe('top left');
    expect(screenPositions(grid).get(2)).toBe('bottom left');
    expect(screenPositions(grid).get(3)).toBe('top right');
    expect(screenPositions(numberScreens([RIGHT])).size).toBe(0);
  });

  it('writes one line per screen for Claude', () => {
    const screens = numberScreens([RIGHT, LEFT]);
    const text = describeScreens(
      [
        { screen: 1, width: 1280, height: 720 },
        { screen: 2, width: 1280, height: 720 },
      ],
      screens,
      2,
    );
    expect(text).toBe('Screen 1 (on the left): 1280x720 pixels.\nScreen 2 (on the right, the mouse pointer is here): 1280x720 pixels.');
  });
});

describe('point tags with screens', () => {
  it('reads the screen number', () => {
    expect(parseTag('10,20:Save button:screen2')).toEqual({ type: 'point', x: 10, y: 20, label: 'Save button', screen: 2 });
    expect(parseTag('10,20:Save:Screen 3')).toMatchObject({ label: 'Save', screen: 3 });
    expect(parseTag('10,20:screen2')).toMatchObject({ label: '', screen: 2 });
    expect(parseTag('10,20:Save')).toEqual({ type: 'point', x: 10, y: 20, label: 'Save' });
    expect(parseTag('10,20:Screenshot tool')).toEqual({ type: 'point', x: 10, y: 20, label: 'Screenshot tool' });
  });
});

describe('prompts with screens', () => {
  const screens = numberScreens([RIGHT, LEFT]);
  it('lists the screens for Guide mode', () => {
    const text = guideUserTextMulti(
      [
        { screen: 1, width: 1280, height: 720 },
        { screen: 2, width: 1280, height: 720, cursor: { x: 5, y: 6 } },
      ],
      screens,
      2,
      'where is the save button',
    );
    expect(text).toContain('2 screens:');
    expect(text).toContain('The mouse pointer is on screen 2 at (5, 6).');
    expect(text).toContain('The user said: where is the save button');
  });
  it('tells Do mode which screen it is on, only when there are several', () => {
    const one = doUserText({ width: 1280, height: 720 }, 'open notes');
    expect(one).not.toContain('switch_display');
    const two = doUserText({ width: 1280, height: 720, screen: 2 }, 'open notes', screens);
    expect(two).toContain('The user has 2 screens: screen 1 (on the left), screen 2 (on the right). This screenshot is screen 2.');
  });
});

// ---------- Do mode: switch_display ----------

const screens: ScreenInfo[] = numberScreens([RIGHT, LEFT]);
function shotOf(displayId: number): ScreenShot {
  const info = screens.find((s) => s.displayId === displayId)!;
  return {
    data: Buffer.from(`shot-${displayId}`),
    mediaType: 'image/png',
    width: 1280,
    height: 720,
    displayId,
    bounds: info.bounds,
    scale: 1280 / 1920,
    captureMs: 30,
    screen: info.number,
  };
}

class Screens implements ScreenPort {
  captures: Array<number | undefined> = [];
  available() {
    return true;
  }
  async capture(displayId?: number): Promise<ScreenShot> {
    this.captures.push(displayId);
    return shotOf(displayId ?? 1);
  }
}

let ids = 0;
function computer(name: string, input: Record<string, unknown> = {}): Anthropic.ContentBlock {
  return { type: 'tool_use', id: `toolu_${++ids}`, name, input, toolset_name: 'computer' } as unknown as Anthropic.ContentBlock;
}
function custom(name: string, input: Record<string, unknown>): Anthropic.ContentBlock {
  return { type: 'tool_use', id: `toolu_${++ids}`, name, input } as unknown as Anthropic.ContentBlock;
}
const reply = (content: Anthropic.ContentBlock[], stopReason = 'tool_use'): AgentStepResult => ({
  content,
  stopReason,
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

class Llm implements DoLlm {
  calls: Array<Parameters<DoLlm['step']>[0] & { sent: Anthropic.MessageParam[] }> = [];
  constructor(private readonly script: AgentStepResult[]) {}
  async step(o: Parameters<DoLlm['step']>[0]): Promise<AgentStepResult> {
    this.calls.push({ ...o, sent: o.messages.map((m) => ({ ...m, content: Array.isArray(m.content) ? [...m.content] : m.content }) as Anthropic.MessageParam) });
    return this.script[this.calls.length - 1] ?? reply([{ type: 'text', text: 'Done.', citations: null } as Anthropic.ContentBlock], 'end_turn');
  }
}

function task(script: AgentStepResult[], list: ScreenInfo[] = screens) {
  const llm = new Llm(script);
  const screen = new Screens();
  const actions: ExecAction[] = [];
  const moved: number[] = [];
  const t = new DoTask(
    {
      llm,
      screen,
      exec: { run: async (a: ExecAction) => (actions.push(a), 'OK'), cursor: () => ({ x: 10, y: 10 }) },
      limits: { maxSteps: 40, maxMs: 300_000, maxImages: 80, settleMs: 0 },
      onDisplay: (id) => moved.push(id),
    },
    shotOf(1),
    'Open Notes on my left screen',
    list,
  );
  const io = { say: () => undefined, flush: () => undefined };
  return { t, llm, screen, actions, moved, io };
}

describe('Do mode on several screens', () => {
  it('offers switch_display and lists the screens', async () => {
    const { t, llm, io } = task([]);
    await t.run(io);
    expect(llm.calls[0]!.tools?.map((x) => x.name)).toEqual([SWITCH_TOOL]);
    const first = llm.calls[0]!.sent[0]!.content as Anthropic.ContentBlockParam[];
    expect((first[1] as Anthropic.TextBlockParam).text).toContain('This screenshot is screen 2.');
  });

  it('does not offer it with one screen', async () => {
    const { t, llm, io } = task([], [screens[1]!]);
    await t.run(io);
    expect(llm.calls[0]!.tools).toBeUndefined();
  });

  it('moves to another screen: screenshot back, then clicks land on that screen', async () => {
    const { t, llm, screen, actions, moved, io } = task([
      reply([custom(SWITCH_TOOL, { screen: 1 })]),
      reply([computer('left_click', { coordinate: [640, 360] })]),
    ]);
    await t.run(io);
    const res = (llm.calls[1]!.sent.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0]!;
    expect(res.is_error).toBeFalsy();
    expect(res.toolset_name).toBeUndefined();
    const blocks = res.content as Anthropic.ContentBlockParam[];
    expect(blocks.map((b) => b.type)).toEqual(['text', 'image']);
    expect((blocks[0] as Anthropic.TextBlockParam).text).toContain('Now on screen 1');
    expect(moved).toEqual([2]);
    expect(t.screenNumber).toBe(1);
    // The centre of the left screen is x -960.
    expect(actions[0]).toMatchObject({ kind: 'click', at: { x: -960, y: 540 } });
    // Follow-up screenshots come from the new screen.
    expect(screen.captures).toEqual([2, 2]);
  });

  it('reports a screen that does not exist', async () => {
    const { t, llm, io } = task([reply([custom(SWITCH_TOOL, { screen: 9 })])]);
    await t.run(io);
    const res = (llm.calls[1]!.sent.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0]!;
    expect(res.is_error).toBe(true);
    expect(String(res.content)).toContain('There is no screen 9. The screens are 1, 2.');
  });

  it('takes the words you say mid-task with the screenshot of its own screen', async () => {
    const { t, llm, io } = task([reply([computer('key', { text: 'Return' })])]);
    await t.run(io);
    t.addUserText('make it bigger', [shotOf(2), shotOf(1)]);
    await t.run(io);
    const last = llm.calls.at(-1)!.sent.at(-1)!.content as Anthropic.ContentBlockParam[];
    const img = last.find((b) => b.type === 'image') as Anthropic.ImageBlockParam;
    expect(Buffer.from((img.source as { data: string }).data, 'base64').toString()).toBe('shot-1');
  });
});
