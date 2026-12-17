import { describe, expect, it } from 'vitest';
import { followStep } from '../src/renderer/overlay/follow';

describe('followStep', () => {
  it('closes half the gap after one half-life', () => {
    const p = followStep({ x: 0, y: 0 }, { x: 100, y: 40 }, 45, 45);
    expect(p.x).toBeCloseTo(50);
    expect(p.y).toBeCloseTo(20);
  });

  it('is frame-rate independent', () => {
    let a = { x: 0, y: 0 };
    for (let i = 0; i < 4; i++) a = followStep(a, { x: 100, y: 0 }, 8);
    const b = followStep({ x: 0, y: 0 }, { x: 100, y: 0 }, 32);
    expect(a.x).toBeCloseTo(b.x, 6);
  });

  it('snaps when very close', () => {
    expect(followStep({ x: 99.95, y: 10 }, { x: 100, y: 10 }, 1)).toEqual({ x: 100, y: 10 });
  });

  it('does not move with zero elapsed time', () => {
    expect(followStep({ x: 5, y: 5 }, { x: 100, y: 100 }, 0)).toEqual({ x: 5, y: 5 });
  });
});
