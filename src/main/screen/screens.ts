// Numbering and describing several screens for Claude (unit tested). Screen 1
// is the left-most; ties go top to bottom. The numbers stay the same from one
// question to the next while the screens don't change.

import { contains } from './coords';
import type { Point, Rect, ScreenInfo } from './types';

export function numberScreens(displays: Array<{ id: number; bounds: Rect }>): ScreenInfo[] {
  return [...displays]
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map((d, i) => ({ number: i + 1, displayId: d.id, bounds: { ...d.bounds } }));
}

/** The screen under a point, or the nearest one. */
export function screenAt(screens: ScreenInfo[], p: Point): ScreenInfo | undefined {
  const hit = screens.find((s) => contains(s.bounds, p));
  if (hit) return hit;
  let best: ScreenInfo | undefined;
  let bestD = Infinity;
  for (const s of screens) {
    const dx = Math.max(s.bounds.x - p.x, 0, p.x - (s.bounds.x + s.bounds.width));
    const dy = Math.max(s.bounds.y - p.y, 0, p.y - (s.bounds.y + s.bounds.height));
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

/** At most max screens, always keeping the pointer's, in screen-number order. */
export function pickScreens(screens: ScreenInfo[], pointerId: number | undefined, max: number): ScreenInfo[] {
  if (screens.length <= max) return screens;
  const pointer = screens.find((s) => s.displayId === pointerId);
  const rest = screens.filter((s) => s !== pointer);
  const keep = pointer ? [pointer, ...rest.slice(0, max - 1)] : rest.slice(0, max);
  return keep.sort((a, b) => a.number - b.number);
}

/** "on the left", "top right" and so on, from where each screen sits. */
export function screenPositions(screens: ScreenInfo[]): Map<number, string> {
  const out = new Map<number, string>();
  if (screens.length < 2) return out;
  const cx = (r: Rect) => r.x + r.width / 2;
  const cy = (r: Rect) => r.y + r.height / 2;
  const xs = screens.map((s) => cx(s.bounds));
  const ys = screens.map((s) => cy(s.bounds));
  const minW = Math.min(...screens.map((s) => s.bounds.width));
  const minH = Math.min(...screens.map((s) => s.bounds.height));
  const spreadX = Math.max(...xs) - Math.min(...xs) >= minW / 2;
  const spreadY = Math.max(...ys) - Math.min(...ys) >= minH / 2;
  const place = (v: number, lo: number, hi: number, words: [string, string, string]) => {
    const t = (v - lo) / (hi - lo || 1);
    return t < 0.25 ? words[0] : t > 0.75 ? words[2] : words[1];
  };
  for (const s of screens) {
    const h = spreadX ? place(cx(s.bounds), Math.min(...xs), Math.max(...xs), ['left', 'middle', 'right']) : 'middle';
    const v = spreadY ? place(cy(s.bounds), Math.min(...ys), Math.max(...ys), ['top', 'middle', 'bottom']) : 'middle';
    let text: string;
    if (h === 'middle' && v === 'middle') text = 'in the middle';
    else if (v === 'middle') text = `on the ${h}`;
    else if (h === 'middle') text = `at the ${v}`;
    else text = `${v} ${h}`;
    out.set(s.number, text);
  }
  return out;
}

/** One line per screen for Claude, e.g. "Screen 1 (on the left): 1280x720 pixels." */
export function describeScreens(
  shots: Array<{ screen?: number; width: number; height: number }>,
  screens: ScreenInfo[],
  pointerScreen: number | undefined,
): string {
  const pos = screenPositions(screens);
  return shots
    .map((s) => {
      const n = s.screen ?? 1;
      const where = pos.get(n);
      const tags = [where, n === pointerScreen ? 'the mouse pointer is here' : ''].filter(Boolean).join(', ');
      return `Screen ${n}${tags ? ` (${tags})` : ''}: ${s.width}x${s.height} pixels.`;
    })
    .join('\n');
}
