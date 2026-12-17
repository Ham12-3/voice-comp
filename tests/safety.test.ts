import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import type { AgentStepResult } from '../src/main/agent/claudeClient';
import { DoTask, NOT_EXECUTED_DECLINED, type DoLlm, type SafetyEvent } from '../src/main/agent/doMode';
import { routeRequest } from '../src/main/agent/router';
import type { ExecAction } from '../src/main/control/executor';
import {
  SafetyGate,
  fieldLabels,
  isSensitiveField,
  labelAt,
  looksLikeCardNumber,
  riskyNarration,
  riskyWord,
  type RegionReader,
} from '../src/main/control/safetyGate';
import type { TextBox } from '../src/main/control/textReader';
import type { ScreenShot } from '../src/main/screen/types';

const SHOT: ScreenShot = {
  data: Buffer.from('png'),
  mediaType: 'image/png',
  width: 1280,
  height: 720,
  displayId: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  scale: 1280 / 1920,
  captureMs: 1,
};

const box = (text: string, x: number, y: number, width = 60, height = 16): TextBox => ({ text, x, y, width, height });

/** A fake screen: text boxes in screenshot pixels; returns those in the region, region-relative. */
function screenWith(boxes: TextBox[]): RegionReader {
  return async (_shot, r) =>
    boxes
      .filter((b) => b.x + b.width >= r.x && b.x <= r.x + r.width && b.y + b.height >= r.y && b.y <= r.y + r.height)
      .map((b) => ({ ...b, x: b.x - r.x, y: b.y - r.y }));
}

describe('safety word checks', () => {
  it('finds risky button labels as whole words', () => {
    expect(riskyWord('Send')).toBe('send');
    expect(riskyWord('Delete draft')).toBe('delete');
    expect(riskyWord('Place  order')).toBe('place order');
    expect(riskyWord('Pay now')).toBe('pay');
    expect(riskyWord('I Agree')).toBe('i agree');
    expect(riskyWord('Sender')).toBeUndefined();
    expect(riskyWord('Payment history')).toBeUndefined();
    expect(riskyWord('Inbox')).toBeUndefined();
  });

  it('spots risky intent in what Claude says', () => {
    expect(riskyNarration('Sending the email now.')).toBe('sending');
    expect(riskyNarration('Deleting the old file.')).toBe('deleting');
    expect(riskyNarration('Opening Notes.')).toBeUndefined();
  });

  it('recognises sensitive field labels', () => {
    for (const t of ['Password', 'Passcode', 'Card number', 'CVV', 'Verification code', 'One-time code', 'PIN']) {
      expect(isSensitiveField(t)).toBe(true);
    }
    expect(isSensitiveField('Email address')).toBe(false);
    expect(isSensitiveField('Spinning')).toBe(false);
  });

  it('spots card numbers with the Luhn check', () => {
    expect(looksLikeCardNumber('4111 1111 1111 1111')).toBe(true);
    expect(looksLikeCardNumber('my card is 4111-1111-1111-1111 ok')).toBe(true);
    expect(looksLikeCardNumber('4111 1111 1111 1112')).toBe(false);
    expect(looksLikeCardNumber('Order 1234567890123')).toBe(false);
    expect(looksLikeCardNumber('hello world')).toBe(false);
  });

  it('picks the label under a point, or the nearest close one', () => {
    const boxes = [box('Send', 100, 100), box('Delete', 300, 100)];
    expect(labelAt(boxes, { x: 120, y: 108 })?.text).toBe('Send');
    expect(labelAt(boxes, { x: 175, y: 108 })?.text).toBe('Send'); // 15 px right of it
    expect(labelAt(boxes, { x: 230, y: 108 })).toBeUndefined(); // between, too far from both
  });

  it('finds the labels of a field: inside, left on the same row, or just above', () => {
    const click = { x: 400, y: 200 };
    const labels = fieldLabels(
      [box('Password', 250, 192), box('Email', 380, 120), box('Remember me', 400, 240), box('Placeholder', 390, 193)],
      click,
    ).map((b) => b.text);
    expect(labels).toEqual(['Password', 'Placeholder']);
    expect(fieldLabels([box('Card number', 380, 165)], click).map((b) => b.text)).toEqual(['Card number']);
  });
});

describe('SafetyGate', () => {
  const ctx = (narration = '', lastClick?: { x: number; y: number }) => ({ shot: SHOT, narration, lastClick });

  it('asks before clicking a Send button and allows other buttons', async () => {
    const gate = new SafetyGate(screenWith([box('Send', 600, 300, 40), box('Attach', 700, 300, 50)]));
    const send = await gate.check({ kind: 'click', at: { x: 615, y: 308 }, name: 'left_click' }, ctx());
    expect(send).toEqual({ kind: 'confirm', word: 'send', summary: 'I\'m about to click "Send"' });
    expect(await gate.check({ kind: 'click', at: { x: 720, y: 308 }, name: 'left_click' }, ctx())).toEqual({ kind: 'allow' });
  });

  it('falls back to what Claude said when it cannot read the screen', async () => {
    const gate = new SafetyGate(async () => {
      throw new Error('no OCR');
    });
    const d = await gate.check({ kind: 'click', at: { x: 10, y: 10 }, name: 'left_click' }, ctx('Sending it now.'));
    expect(d.kind).toBe('confirm');
    expect(await gate.check({ kind: 'click', at: { x: 10, y: 10 }, name: 'left_click' }, ctx('Opening the menu.'))).toEqual({
      kind: 'allow',
    });
  });

  it('asks before Return when Claude says it is sending', async () => {
    const gate = new SafetyGate(undefined);
    expect((await gate.check({ kind: 'key', text: 'Return' }, ctx('Sending the message.'))).kind).toBe('confirm');
    expect((await gate.check({ kind: 'key', text: 'super+Return' }, ctx('Posting it.'))).kind).toBe('confirm');
    expect(await gate.check({ kind: 'key', text: 'Return' }, ctx('Searching for TextEdit.'))).toEqual({ kind: 'allow' });
    expect(await gate.check({ kind: 'key', text: 'super+s' }, ctx('Sending.'))).toEqual({ kind: 'allow' });
  });

  it('treats a new line in typed text like Return', async () => {
    const gate = new SafetyGate(undefined);
    expect((await gate.check({ kind: 'type', text: 'see you soon\n' }, ctx('Sending the reply.'))).kind).toBe('confirm');
    expect(await gate.check({ kind: 'type', text: 'reed.co.uk\n' }, ctx('Opening Reed.'))).toEqual({ kind: 'allow' });
    expect(await gate.check({ kind: 'type', text: 'see you soon' }, ctx('Sending the reply.'))).toEqual({ kind: 'allow' });
  });

  it('blocks typing into a password field or typing a card number', async () => {
    const gate = new SafetyGate(screenWith([box('Password', 300, 192, 70)]));
    const pw = await gate.check({ kind: 'type', text: 'hunter2' }, ctx('', { x: 450, y: 200 }));
    expect(pw.kind).toBe('block');
    expect(await gate.check({ kind: 'type', text: 'hello' }, ctx('', { x: 450, y: 400 }))).toEqual({ kind: 'allow' });
    const card = await gate.check({ kind: 'type', text: '4111111111111111' }, ctx());
    expect(card.kind).toBe('block');
  });
});

// ---------- the Do loop with confirmations ----------

let ids = 0;
const use = (name: string, input: Record<string, unknown> = {}, toolset = true) =>
  ({ type: 'tool_use', id: `t${++ids}`, name, input, ...(toolset ? { toolset_name: 'computer' } : {}) }) as unknown as Anthropic.ContentBlock;
const say = (t: string) => ({ type: 'text', text: t, citations: null }) as Anthropic.ContentBlock;
const step = (content: Anthropic.ContentBlock[], stop = 'tool_use'): AgentStepResult => ({
  content,
  stopReason: stop,
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

function setup(script: AgentStepResult[], gate?: SafetyGate) {
  const sent: Anthropic.MessageParam[][] = [];
  const llm: DoLlm = {
    step: async (o) => {
      sent.push([...o.messages]);
      const r = script[sent.length - 1] ?? step([say('Done.')], 'end_turn');
      for (const b of r.content) if (b.type === 'text') o.onText(b.text);
      return r;
    },
  };
  const actions: ExecAction[] = [];
  const task = new DoTask(
    {
      llm,
      screen: { available: () => true, capture: async () => SHOT },
      exec: {
        run: async (a) => {
          actions.push(a);
          return 'OK';
        },
        cursor: () => ({ x: 0, y: 0 }),
      },
      ...(gate ? { gate } : {}),
      limits: { maxSteps: 40, maxMs: 300_000, maxImages: 80, settleMs: 0 },
    },
    SHOT,
    'Write an email to myself saying test and send it',
  );
  const events: SafetyEvent[] = [];
  const io = { say: () => undefined, flush: () => undefined, onSafety: (e: SafetyEvent) => events.push(e) };
  return { task, sent, actions, events, io };
}

const lastResults = (msgs: Anthropic.MessageParam[]) =>
  (msgs.at(-1)!.content as Anthropic.ContentBlockParam[]).filter((b) => b.type === 'tool_result') as Anthropic.ToolResultBlockParam[];

describe('Do mode confirmations', () => {
  it('request_confirmation pauses the task; a yes carries on with the rest of the batch', async () => {
    const { task, sent, actions, io, events } = setup([
      step([say('Draft ready.'), use('request_confirmation', { summary: 'Send the email to you with the subject Test' }, false), use('left_click', { coordinate: [600, 300] })]),
      step([say('Sent.')], 'end_turn'),
    ]);
    expect(await task.run(io)).toBe('confirm');
    expect(task.pendingConfirmation).toEqual({ summary: 'Send the email to you with the subject Test', via: 'tool' });
    expect(actions).toHaveLength(0);

    task.answer(true, 'yes');
    expect(await task.run(io)).toBe('done');
    expect(actions.map((a) => a.kind)).toEqual(['click']);
    const res = lastResults(sent[1]!);
    expect(res[0]?.content).toMatch(/^The user approved/);
    expect(res[0]?.toolset_name).toBeUndefined();
    expect(res[1]?.toolset_name).toBe('computer');
    expect(events.map((e) => e.kind)).toEqual(['confirm', 'approved']);
  });

  it('a no tells Claude what you said and skips the rest of the batch', async () => {
    const { task, sent, actions, io } = setup([
      step([use('request_confirmation', { summary: 'Send it' }, false), use('left_click', { coordinate: [600, 300] })]),
    ]);
    await task.run(io);
    task.answer(false, 'No, change the subject to Hello first');
    await task.run(io);
    expect(actions).toHaveLength(0);
    const res = lastResults(sent[1]!);
    expect(res[0]?.content).toContain('did not approve');
    expect(res[0]?.content).toContain('change the subject to Hello');
    expect(res[1]?.content).toBe(NOT_EXECUTED_DECLINED);
  });

  it('the safety gate pauses before a risky click Claude did not ask about', async () => {
    const gate = new SafetyGate(screenWith([box('Send', 590, 292, 40)]));
    const { task, actions, io } = setup([step([use('type', { text: 'test' }), use('left_click', { coordinate: [600, 300] })])], gate);
    expect(await task.run(io)).toBe('confirm');
    expect(task.pendingConfirmation?.via).toBe('gate');
    expect(task.pendingConfirmation?.summary).toBe('I\'m about to click "Send"');
    expect(actions.map((a) => a.kind)).toEqual(['type']);
    task.answer(true, 'yes');
    expect(await task.run(io)).toBe('done');
    expect(actions.map((a) => a.kind)).toEqual(['type', 'click']);
  });

  it("Claude's own confirmation covers the next risky click without asking twice", async () => {
    const gate = new SafetyGate(screenWith([box('Send', 590, 292, 40)]));
    const { task, actions, io } = setup(
      [
        step([use('request_confirmation', { summary: 'Send the email' }, false)]),
        step([use('left_click', { coordinate: [600, 300] })]),
        step([use('left_click', { coordinate: [600, 300] })]),
      ],
      gate,
    );
    await task.run(io);
    task.answer(true, 'yes please');
    // The first Send click is covered; a second one later asks again.
    expect(await task.run(io)).toBe('confirm');
    expect(actions).toHaveLength(1);
  });

  it('blocks typing a password and tells Claude to ask the user', async () => {
    const gate = new SafetyGate(screenWith([box('Password', 300, 192, 70)]));
    const { task, sent, actions, io, events } = setup(
      [step([use('left_click', { coordinate: [450, 200] }), use('type', { text: 'hunter2' }), use('key', { text: 'Return' })])],
      gate,
    );
    await task.run(io);
    expect(actions.map((a) => a.kind)).toEqual(['click']);
    const res = lastResults(sent[1]!);
    expect(res[1]?.is_error).toBe(true);
    expect(res[1]?.content).toMatch(/Blocked by a safety rule.*ask the user/);
    expect(events.some((e) => e.kind === 'blocked')).toBe(true);
  });
});

describe('routing while a confirmation is pending', () => {
  it('only a clear yes approves', () => {
    for (const t of ['yes', 'Yes, go ahead.', 'yeah send it', 'OK', 'Sure, thanks!', 'go ahead']) {
      expect(routeRequest(t, 'auto', 'confirming')).toBe('approve');
    }
    for (const t of ['no', 'Not yet', 'Yes but change the subject first', 'What does it say?', 'hmm']) {
      expect(routeRequest(t, 'auto', 'confirming')).toBe('decline');
    }
    expect(routeRequest('stop', 'auto', 'confirming')).toBe('stop');
    expect(routeRequest('yes', 'guide', 'confirming')).toBe('approve');
  });
});
