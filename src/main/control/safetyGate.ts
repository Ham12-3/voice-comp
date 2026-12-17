// SafetyGate (spec section 11): every Do mode action is checked before it runs.
//
// Claude is told to call request_confirmation before risky steps. This is the
// backup in case it doesn't:
//   - a click on a button whose label says Send, Delete, Pay, Buy, Submit,
//     Confirm (and similar) asks you first;
//   - pressing Return (or a send shortcut) right after Claude says it is
//     sending, deleting, paying... asks you first;
//   - typing into a password, card or one-time-code field, or typing what
//     looks like a card number, is blocked: you type those yourself.
// The label is read on this computer from the latest screenshot.

import type { Point, ScreenShot } from '../screen/types';
import type { TextBox } from './textReader';

export type GateDecision =
  | { kind: 'allow' }
  | { kind: 'confirm'; summary: string; word: string }
  | { kind: 'block'; reason: string };

export type GateAction =
  | { kind: 'click'; at?: Point; name: string }
  | { kind: 'key'; text: string }
  | { kind: 'type'; text: string }
  | { kind: 'other' };

export interface GateContext {
  /** The latest screenshot, in whose pixels `at` and `lastClick` are. */
  shot: ScreenShot;
  /** What Claude has said this turn (text and progress notes). */
  narration: string;
  /** Where the agent last clicked, in screenshot pixels. */
  lastClick: Point | undefined;
}

/** Reads text from a region of a screenshot (screenshot pixels). */
export type RegionReader = (
  shot: ScreenShot,
  region: { x: number; y: number; width: number; height: number },
) => Promise<TextBox[]>;

const RISKY = [
  'send',
  'send now',
  'delete',
  'delete forever',
  'remove',
  'erase',
  'empty trash',
  'empty bin',
  'pay',
  'pay now',
  'buy',
  'buy now',
  'purchase',
  'place order',
  'checkout',
  'check out',
  'submit',
  'confirm',
  'post',
  'publish',
  'transfer',
  'accept',
  'agree',
  'i agree',
  'uninstall',
  'unsubscribe',
  'subscribe',
  'sign up',
];

const RISKY_RE = new RegExp(`\\b(${RISKY.map((w) => w.replace(/ /g, '\\s+')).join('|')})\\b`, 'i');

/** Verbs in Claude's narration that make a following Return risky. */
const RISKY_NARRATION = /\b(send(?:ing)?|sent|delet(?:e|ing)|remov(?:e|ing)|pay(?:ing)?|buy(?:ing)?|purchas(?:e|ing)|submit(?:ting)?|post(?:ing)?|publish(?:ing)?|transfer(?:ring)?|confirm(?:ing)?|order(?:ing)?|erase|erasing|empty(?:ing)? the (?:trash|bin))\b/i;

const SENSITIVE_FIELD = /\b(pass ?word|passcode|pass ?phrase|pin|card ?number|credit card|debit card|cvv|cvc|security code|expir(?:y|ation)|verification code|one[- ]time|otp|2fa|two[- ]factor|authenticator|sort code|routing number|account number|social security|ssn)\b/i;

/** The risky word in a button label, if any. */
export function riskyWord(label: string): string | undefined {
  return RISKY_RE.exec(label)?.[1]?.toLowerCase().replace(/\s+/g, ' ');
}

export function riskyNarration(text: string): string | undefined {
  return RISKY_NARRATION.exec(text)?.[1]?.toLowerCase();
}

export function isSensitiveField(text: string): boolean {
  return SENSITIVE_FIELD.test(text);
}

/** 13 to 19 digits (spaces or dashes allowed) that pass the Luhn check. */
export function looksLikeCardNumber(text: string): boolean {
  for (const m of text.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

const SUBMIT_KEYS = /^(?:(?:ctrl|control|super|cmd|command|meta|shift|alt)\+)*(?:return|enter|kp_enter)$/i;

/**
 * The label under a point: the text box containing it, else the nearest one
 * within `maxGap` px. Boxes are in the same pixels as the point.
 */
export function labelAt(boxes: TextBox[], p: Point, maxGap = 24): TextBox | undefined {
  let best: TextBox | undefined;
  let bestD = Infinity;
  for (const b of boxes) {
    const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.width));
    const dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.height));
    const d = Math.hypot(dx, dy);
    if (d < bestD) {
      bestD = d;
      best = b;
    }
  }
  return bestD <= maxGap ? best : undefined;
}

/**
 * Text that labels the field at a click: inside it (placeholder), on the same
 * row to its left, or just above it.
 */
export function fieldLabels(boxes: TextBox[], click: Point): TextBox[] {
  return boxes.filter((b) => {
    const cy = b.y + b.height / 2;
    const sameRow = Math.abs(cy - click.y) <= 14 && b.x <= click.x + 40;
    const above = click.y - (b.y + b.height) >= 0 && click.y - (b.y + b.height) <= 30 && Math.abs(b.x - click.x) <= 200;
    return sameRow || above;
  });
}

export class SafetyGate {
  constructor(
    private readonly read: RegionReader | undefined,
    private readonly log: (msg: string, data?: unknown) => void = () => undefined,
  ) {}

  async check(a: GateAction, ctx: GateContext): Promise<GateDecision> {
    switch (a.kind) {
      case 'click':
        return this.checkClick(a.at ?? ctx.lastClick, ctx);
      case 'key':
        if (!SUBMIT_KEYS.test(a.text.trim())) return { kind: 'allow' };
        {
          const word = riskyNarration(ctx.narration);
          if (word) return { kind: 'confirm', word, summary: `I'm about to press ${keyName(a.text)} to ${word.replace(/ing$/, '')}` };
        }
        return { kind: 'allow' };
      case 'type':
        return this.checkType(a.text, ctx);
      default:
        return { kind: 'allow' };
    }
  }

  private async checkClick(at: Point | undefined, ctx: GateContext): Promise<GateDecision> {
    if (!at) return { kind: 'allow' };
    const boxes = await this.readAround(ctx.shot, at, 160, 36);
    if (boxes === undefined) {
      // Can't read the screen here: fall back to what Claude said.
      const word = riskyNarration(ctx.narration);
      return word ? { kind: 'confirm', word, summary: `I'm about to click to ${word.replace(/ing$/, '')}` } : { kind: 'allow' };
    }
    const label = labelAt(boxes, at);
    const word = label ? riskyWord(label.text) : undefined;
    if (!label || !word) return { kind: 'allow' };
    return { kind: 'confirm', word, summary: `I'm about to click "${label.text.trim().slice(0, 40)}"` };
  }

  private async checkType(text: string, ctx: GateContext): Promise<GateDecision> {
    if (looksLikeCardNumber(text)) {
      return { kind: 'block', reason: 'That looks like a card number. The user must type card details themselves.' };
    }
    // Field labels sit left of or above the field.
    const boxes = ctx.lastClick ? await this.readAround(ctx.shot, ctx.lastClick, 260, 60) : [];
    const hit = ctx.lastClick ? fieldLabels(boxes ?? [], ctx.lastClick).find((b) => isSensitiveField(b.text)) : undefined;
    if (hit) {
      return {
        kind: 'block',
        reason: `The field looks like "${hit.text.trim().slice(0, 30)}". Passwords, card details and one-time codes must be typed by the user.`,
      };
    }
    // A new line in typed text presses Return, which can send: same check as the Return key.
    if (/[\r\n]/.test(text)) {
      const word = riskyNarration(ctx.narration);
      if (word) return { kind: 'confirm', word, summary: `I'm about to type and press Return to ${word.replace(/ing$/, '')}` };
    }
    return { kind: 'allow' };
  }

  /** Text boxes around a point, in screenshot pixels, or undefined if unreadable. */
  private async readAround(shot: ScreenShot, at: Point, halfW: number, halfH: number): Promise<TextBox[] | undefined> {
    if (!this.read) return undefined;
    const x = Math.max(0, Math.round(at.x - halfW));
    const y = Math.max(0, Math.round(at.y - halfH));
    const region = {
      x,
      y,
      width: Math.min(shot.width, Math.round(at.x + halfW)) - x,
      height: Math.min(shot.height, Math.round(at.y + halfH)) - y,
    };
    if (region.width < 8 || region.height < 8) return [];
    try {
      const boxes = await this.read(shot, region);
      return boxes.map((b) => ({ ...b, x: b.x + region.x, y: b.y + region.y }));
    } catch (err) {
      this.log('safety check could not read the screen', { err: String(err) });
      return undefined;
    }
  }
}

function keyName(text: string): string {
  return text
    .split('+')
    .map((k) => (/^(super|cmd|command|meta)$/i.test(k) ? 'Command' : k.length > 1 ? k[0]!.toUpperCase() + k.slice(1) : k))
    .join('+');
}
