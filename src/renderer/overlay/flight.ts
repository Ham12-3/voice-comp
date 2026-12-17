// The buddy's pointing flight: a quadratic bezier arc from where it is to the
// target, with ease-in-out timing (unit tested).

export interface Pt {
  x: number;
  y: number;
}

export interface Flight {
  from: Pt;
  ctrl: Pt;
  to: Pt;
  startMs: number;
  durationMs: number;
}

export function planFlight(from: Pt, to: Pt, startMs: number): Flight {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  // Longer trips take a little longer, within limits.
  const durationMs = Math.min(900, Math.max(420, 320 + dist * 0.45));
  // Bend the path sideways, always bulging upward so it reads as an arc.
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  if (dist < 1) return { from, ctrl: mid, to, startMs, durationMs: 1 };
  let nx = -dy / dist;
  let ny = dx / dist;
  if (ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const bend = Math.min(dist * 0.3, 180);
  return { from, ctrl: { x: mid.x + nx * bend, y: mid.y + ny * bend }, to, startMs, durationMs };
}

/** Position at time nowMs, and whether the flight has finished. */
export function flightAt(f: Flight, nowMs: number): { p: Pt; done: boolean } {
  const raw = (nowMs - f.startMs) / f.durationMs;
  if (raw >= 1) return { p: { ...f.to }, done: true };
  const t = easeInOutCubic(Math.max(0, raw));
  const u = 1 - t;
  return {
    p: {
      x: u * u * f.from.x + 2 * u * t * f.ctrl.x + t * t * f.to.x,
      y: u * u * f.from.y + 2 * u * t * f.ctrl.y + t * t * f.to.y,
    },
    done: false,
  };
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}
