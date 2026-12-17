export interface Point {
  x: number;
  y: number;
}

/**
 * One frame of smooth following. Frame-rate independent exponential easing:
 * after `halfLifeMs` the buddy has closed half the gap to the target.
 */
export function followStep(from: Point, to: Point, dtMs: number, halfLifeMs = 45): Point {
  const t = 1 - Math.pow(0.5, dtMs / halfLifeMs);
  const x = from.x + (to.x - from.x) * t;
  const y = from.y + (to.y - from.y) * t;
  // Snap when close, so it settles exactly instead of creeping forever.
  if (Math.abs(to.x - x) < 0.1 && Math.abs(to.y - y) < 0.1) return { ...to };
  return { x, y };
}
