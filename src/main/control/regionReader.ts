// Crops a region from a screenshot (in memory) and reads its text, for the
// safety check. The crop is upscaled 2x because screenshots are downscaled.

import { nativeImage } from 'electron';
import type { RegionReader } from './safetyGate';
import type { TextReader } from './textReader';

export function createRegionReader(reader: TextReader, timeoutMs: number): RegionReader {
  return async (shot, region) => {
    const crop = nativeImage.createFromBuffer(shot.data).crop(region);
    const size = { width: region.width * 2, height: region.height * 2 };
    const png = crop.resize({ ...size, quality: 'best' }).toPNG();
    const boxes = await reader.read(png, size, timeoutMs);
    return boxes.map((b) => ({ ...b, x: b.x / 2, y: b.y / 2, width: b.width / 2, height: b.height / 2 }));
  };
}
