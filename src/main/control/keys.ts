// Turns Claude's key text ("ctrl+shift+Tab", "Return", "super+space") into
// robotjs key names and modifiers (unit tested).
//
// Claude's names are xdotool-style and case-insensitive. `super` (and cmd,
// command, meta, win) is Command on macOS and the Windows key on Windows;
// robotjs calls both "command".

export type RobotModifier = 'command' | 'alt' | 'control' | 'shift';

export interface KeyCombo {
  key: string;
  modifiers: RobotModifier[];
}

const MODIFIERS: Record<string, RobotModifier> = {
  ctrl: 'control',
  control: 'control',
  ctl: 'control',
  shift: 'shift',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  super: 'command',
  cmd: 'command',
  command: 'command',
  meta: 'command',
  win: 'command',
  windows: 'command',
};

const KEYS: Record<string, string> = {
  return: 'enter',
  enter: 'enter',
  kp_enter: 'enter',
  tab: 'tab',
  iso_left_tab: 'tab',
  escape: 'escape',
  esc: 'escape',
  space: 'space',
  backspace: 'backspace',
  back_space: 'backspace',
  delete: 'delete',
  del: 'delete',
  insert: 'insert',
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
  home: 'home',
  end: 'end',
  page_up: 'pageup',
  pageup: 'pageup',
  prior: 'pageup',
  page_down: 'pagedown',
  pagedown: 'pagedown',
  next: 'pagedown',
  caps_lock: 'capslock',
  capslock: 'capslock',
  print: 'printscreen',
  menu: 'menu',
  minus: '-',
  equal: '=',
  plus: '+',
  comma: ',',
  period: '.',
  slash: '/',
  backslash: '\\',
  semicolon: ';',
  apostrophe: "'",
  grave: '`',
  bracketleft: '[',
  bracketright: ']',
  xf86audiomute: 'audio_mute',
  xf86audiolowervolume: 'audio_vol_down',
  xf86audioraisevolume: 'audio_vol_up',
  xf86audioplay: 'audio_play',
};

/** Modifier-only text, as on clicks and scrolls ("shift", "ctrl+shift"). */
export function parseModifiers(text: string | null | undefined): RobotModifier[] {
  if (!text || !text.trim()) return [];
  const out: RobotModifier[] = [];
  for (const raw of splitCombo(text)) {
    const m = MODIFIERS[raw.toLowerCase()];
    if (!m) throw new Error(`Unknown modifier "${raw}"`);
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

/** A key with optional modifiers, as on `key` and `hold_key`. */
export function parseKeyCombo(text: string): KeyCombo {
  const parts = splitCombo(text);
  if (parts.length === 0) throw new Error('Empty key');
  const last = parts[parts.length - 1]!;
  const modifiers = parseModifiers(parts.slice(0, -1).join('+'));
  // A lone modifier ("shift") is pressed as a key.
  const lone = MODIFIERS[last.toLowerCase()];
  if (lone && parts.length === 1) return { key: lone, modifiers: [] };
  return { key: keyName(last), modifiers };
}

function keyName(raw: string): string {
  const lower = raw.toLowerCase();
  const mapped = KEYS[lower];
  if (mapped) return mapped;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower;
  if (/^kp_[0-9]$/.test(lower)) return `numpad_${lower.slice(3)}`;
  // A single printable character: keep its case off (robotjs wants lowercase).
  if ([...raw].length === 1) return raw.toLowerCase();
  throw new Error(`Unknown key "${raw}"`);
}

/** "ctrl+plus" style text; a literal "+" key is written "plus" or as a trailing "+". */
function splitCombo(text: string): string[] {
  const t = text.trim();
  if (t === '+') return ['+'];
  const parts = t.split('+').map((p) => p.trim());
  // "ctrl++" means ctrl and the + key.
  if (t.endsWith('++')) return [...parts.slice(0, -2).filter(Boolean), '+'];
  return parts.filter(Boolean);
}
