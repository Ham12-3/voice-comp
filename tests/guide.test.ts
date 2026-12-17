import { describe, expect, it } from 'vitest';
import { PointTagParser, parseTag, type Segment } from '../src/main/agent/pointTags';
import { guideUserText } from '../src/main/agent/prompts';
import { buildCalibrationPage, questionFor, rng } from '../src/main/screen/calibrationPage';
import { fitWithin, fitsAllModelTiers, imageToScreen, screenToImage, visualTokens } from '../src/main/screen/coords';
import { imageSize } from '../src/main/screen/imageSize';
import { easeInOutCubic, flightAt, planFlight } from '../src/renderer/overlay/flight';

function run(deltas: string[]): Segment[] {
  const p = new PointTagParser();
  const out: Segment[] = [];
  for (const d of deltas) out.push(...p.push(d));
  out.push(...p.flush());
  // Merge adjacent text for easy comparison.
  const merged: Segment[] = [];
  for (const s of out) {
    const last = merged[merged.length - 1];
    if (s.type === 'text' && last?.type === 'text') last.text += s.text;
    else merged.push({ ...s });
  }
  return merged;
}

describe('PointTagParser', () => {
  it('splits text and points in order', () => {
    expect(run(['Click Wallpaper. [POINT:120,340:Wallpaper] Then pick one.'])).toEqual([
      { type: 'text', text: 'Click Wallpaper. ' },
      { type: 'point', x: 120, y: 340, label: 'Wallpaper' },
      { type: 'text', text: ' Then pick one.' },
    ]);
  });

  it('handles a tag split across many deltas', () => {
    const deltas = 'Here. [POINT:1,2:Save button] Done.'.split('');
    expect(run(deltas)).toEqual([
      { type: 'text', text: 'Here. ' },
      { type: 'point', x: 1, y: 2, label: 'Save button' },
      { type: 'text', text: ' Done.' },
    ]);
  });

  it('never leaks a partial tag as text', () => {
    const p = new PointTagParser();
    expect(p.push('Look [POI')).toEqual([{ type: 'text', text: 'Look ' }]);
    expect(p.push('NT:5,6')).toEqual([]);
    expect(p.flush()).toEqual([]);
  });

  it('keeps ordinary brackets as text', () => {
    expect(run(['Press [Enter] or [P', 'ause].'])).toEqual([{ type: 'text', text: 'Press [Enter] or [Pause].' }]);
  });

  it('accepts decimals, spaces, lowercase and a screen suffix; drops POINT:none', () => {
    expect(parseTag(' 10.5 , 20 : Dock icon :screen1')).toEqual({ type: 'point', x: 10.5, y: 20, label: 'Dock icon', screen: 1 });
    expect(run(['[point:3,4]'])).toEqual([{ type: 'point', x: 3, y: 4, label: '' }]);
    expect(run(['Nothing to show. [POINT:none]'])).toEqual([{ type: 'text', text: 'Nothing to show. ' }]);
  });

  it('gives up on an unclosed tag that runs too long', () => {
    const long = '[POINT:' + 'x'.repeat(200);
    const out = run([long + ' end']);
    expect(out[0]?.type).toBe('text');
  });
});

describe('coords', () => {
  it('fits a display into 1280 on the long edge', () => {
    expect(fitWithin(1920, 1080, 1280)).toEqual({ width: 1280, height: 720 });
    expect(fitWithin(1080, 1920, 1280)).toEqual({ width: 720, height: 1280 });
    expect(fitWithin(1024, 768, 1280)).toEqual({ width: 1024, height: 768 });
  });

  it('keeps 1280-wide screenshots inside every model tier', () => {
    expect(visualTokens(1280, 720)).toBe(46 * 26);
    expect(fitsAllModelTiers(1280, 720)).toBe(true);
    expect(fitsAllModelTiers(1280, 800)).toBe(true);
    expect(fitsAllModelTiers(1920, 1080)).toBe(false);
  });

  it('maps screenshot pixels to global points and back', () => {
    // A 1920x1080 display placed to the right of another one.
    const shot = { width: 1280, height: 720, bounds: { x: 1440, y: 0, width: 1920, height: 1080 }, scale: 1280 / 1920 };
    expect(imageToScreen({ x: 640, y: 360 }, shot)).toEqual({ x: 1440 + 960, y: 540 });
    expect(screenToImage({ x: 1440 + 960, y: 540 }, shot)).toEqual({ x: 640, y: 360 });
    expect(screenToImage({ x: 10, y: 10 }, shot)).toBeUndefined();
  });

  it('clamps slightly-out points and rejects far ones', () => {
    const shot = { width: 100, height: 100, bounds: { x: 0, y: 0, width: 100, height: 100 }, scale: 1 };
    expect(imageToScreen({ x: 103, y: -2 }, shot)).toEqual({ x: 99, y: 0 });
    expect(imageToScreen({ x: 500, y: 50 }, shot)).toBeUndefined();
    expect(imageToScreen({ x: Number.NaN, y: 50 }, shot)).toBeUndefined();
  });
});

describe('imageSize', () => {
  it('reads PNG headers', () => {
    const png = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(1280, 16);
    png.writeUInt32BE(720, 20);
    expect(imageSize(png)).toEqual({ width: 1280, height: 720 });
  });

  it('reads JPEG SOF0 after other segments', () => {
    const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
    const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x01, 0x01, 0x11, 0x00]);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(8)]);
    expect(imageSize(jpg)).toEqual({ width: 1280, height: 720 });
  });

  it('returns undefined for other data', () => {
    expect(imageSize(Buffer.from('not an image at all'))).toBeUndefined();
  });
});

describe('flight', () => {
  it('starts at the start, ends exactly on the target', () => {
    const f = planFlight({ x: 0, y: 500 }, { x: 800, y: 500 }, 1000);
    expect(flightAt(f, 1000).p).toEqual({ x: 0, y: 500 });
    const end = flightAt(f, 1000 + f.durationMs);
    expect(end.done).toBe(true);
    expect(end.p).toEqual({ x: 800, y: 500 });
  });

  it('arcs upward on the way', () => {
    const f = planFlight({ x: 0, y: 500 }, { x: 800, y: 500 }, 0);
    const mid = flightAt(f, f.durationMs / 2).p;
    expect(mid.y).toBeLessThan(500);
    expect(mid.x).toBeCloseTo(400, 0);
  });

  it('keeps duration within limits', () => {
    expect(planFlight({ x: 0, y: 0 }, { x: 10, y: 0 }, 0).durationMs).toBe(420);
    expect(planFlight({ x: 0, y: 0 }, { x: 5000, y: 0 }, 0).durationMs).toBe(900);
  });

  it('eases in and out', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(0.5)).toBe(0.5);
    expect(easeInOutCubic(1)).toBe(1);
  });
});

describe('guide prompt text', () => {
  it('labels the screenshot size and pointer', () => {
    expect(guideUserText({ width: 1280, height: 720, cursor: { x: 10, y: 20 } }, 'what is this?')).toBe(
      'Screenshot: 1280x720 pixels. The mouse pointer is at (10, 20).\nThe user said: what is this?',
    );
    expect(guideUserText({ width: 1280, height: 720 }, 'hi')).toBe('Screenshot: 1280x720 pixels.\nThe user said: hi');
  });
});

describe('calibration page', () => {
  it('is deterministic for a seed and marks every target', () => {
    const a = buildCalibrationPage(42);
    const b = buildCalibrationPage(42);
    expect(a.html).toBe(b.html);
    expect(a.targets).toHaveLength(5);
    for (const t of a.targets) expect(a.html).toContain(`data-t="${t.label}"`);
    expect(new Set(a.targets.map((t) => t.label)).size).toBe(5);
  });

  it('varies with the seed', () => {
    expect(buildCalibrationPage(1).html).not.toBe(buildCalibrationPage(2).html);
  });

  it('asks a natural question per kind', () => {
    expect(questionFor({ label: 'Save', kind: 'button' })).toBe('Where is the Save button?');
    expect(questionFor({ label: 'Dark mode', kind: 'switch' })).toBe('Where is the switch for Dark mode?');
  });

  it('rng stays in [0, 1)', () => {
    const r = rng(7);
    for (let i = 0; i < 1000; i++) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});
