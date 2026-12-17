// Coordinate maths between screenshot pixels and global screen points
// (unit tested).

import type { Point, Rect, ScreenShot } from './types';

/** Largest size with the same aspect ratio whose long edge is at most maxEdge. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= maxEdge) return { width: Math.round(width), height: Math.round(height) };
  const k = maxEdge / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/**
 * Claude's visual token cost for an image: ceil(w/28) * ceil(h/28).
 * The API rejects or resizes images over the model's limits, so we keep ours
 * well under them (1280 px long edge is about 1,200 to 1,350 tokens).
 */
export function visualTokens(width: number, height: number): number {
  return Math.ceil(width / 28) * Math.ceil(height / 28);
}

/** Whether Claude will use the image as-is on every current model tier. */
export function fitsAllModelTiers(width: number, height: number): boolean {
  const edge = (n: number) => Math.ceil(n / 28) * 28;
  return edge(width) <= 1568 && edge(height) <= 1568 && visualTokens(width, height) <= 1568;
}

/**
 * A point Claude gave in screenshot pixels, to global screen coordinates.
 * Returns undefined for points well outside the image (a bad answer).
 */
export function imageToScreen(
  p: Point,
  shot: Pick<ScreenShot, 'width' | 'height' | 'bounds' | 'scale'>,
  slackPx = 8,
): Point | undefined {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return undefined;
  if (p.x < -slackPx || p.y < -slackPx || p.x > shot.width + slackPx || p.y > shot.height + slackPx) {
    return undefined;
  }
  const x = clamp(p.x, 0, shot.width - 1);
  const y = clamp(p.y, 0, shot.height - 1);
  return { x: shot.bounds.x + x / shot.scale, y: shot.bounds.y + y / shot.scale };
}

/** A global screen point to screenshot pixels, or undefined if off the display. */
export function screenToImage(p: Point, shot: Pick<ScreenShot, 'bounds' | 'scale'>): Point | undefined {
  if (!contains(shot.bounds, p)) return undefined;
  return {
    x: Math.round((p.x - shot.bounds.x) * shot.scale),
    y: Math.round((p.y - shot.bounds.y) * shot.scale),
  };
}

export function contains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
