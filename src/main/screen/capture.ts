// Captures the display under the cursor, scaled so the long edge is at most
// config.screen.maxLongEdge, and remembers the scale so Claude's coordinates
// can be mapped back. Screenshots stay in memory; they are written to disk only
// when config.debug.saveScreenshots is on.

import { app, desktopCapturer, screen, systemPreferences, type NativeImage } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '../config';
import { createLogger } from '../logger';
import { fitWithin, fitsAllModelTiers, screenToImage } from './coords';
import { imageSize } from './imageSize';
import type { ImageMediaType, ScreenPort, ScreenShot } from './types';

const log = createLogger('screen');

/** Runs fn with the overlay hidden so the buddy never appears in a screenshot. */
export type HideOverlay = <T>(fn: () => Promise<T>) => Promise<T>;

export class ScreenService implements ScreenPort {
  constructor(private readonly hideOverlay: HideOverlay) {}

  available(): boolean {
    if (process.platform !== 'darwin') return true;
    return systemPreferences.getMediaAccessStatus('screen') === 'granted';
  }

  async capture(): Promise<ScreenShot> {
    const started = performance.now();
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const target = fitWithin(display.bounds.width, display.bounds.height, config.screen.maxLongEdge);

    const sources = await this.hideOverlay(() =>
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: target }),
    );
    const source =
      sources.find((s) => s.display_id === String(display.id)) ??
      (sources.length === 1 ? sources[0] : undefined);
    if (!source) throw new Error(`No capture source for display ${display.id}`);
    if (source.thumbnail.isEmpty()) {
      throw new Error('The screen capture was empty. Check the Screen Recording permission.');
    }

    const { data, mediaType } = encode(fitImage(source.thumbnail, target));
    const size = imageSize(data);
    if (!size) throw new Error('Could not read the screenshot size');
    if (!fitsAllModelTiers(size.width, size.height)) {
      log.warn('screenshot is larger than the model limits', size);
    }

    const scale = size.width / display.bounds.width;
    const shot: ScreenShot = {
      data,
      mediaType,
      width: size.width,
      height: size.height,
      displayId: display.id,
      bounds: { ...display.bounds },
      scale,
      captureMs: Math.round(performance.now() - started),
    };
    const pointer = screenToImage(cursor, shot);
    if (pointer) shot.cursor = pointer;

    log.debug('captured', {
      display: display.id,
      size,
      bytes: data.length,
      ms: shot.captureMs,
    });
    if (config.debug.saveScreenshots) void saveForDebug(shot);
    return shot;
  }
}

/** Resizes only if Electron gave us something other than what we asked for. */
function fitImage(img: NativeImage, target: { width: number; height: number }): NativeImage {
  const s = img.getSize();
  if (s.width === target.width && s.height === target.height) return img;
  return img.resize({ width: target.width, height: target.height, quality: 'best' });
}

function encode(img: NativeImage): { data: Buffer; mediaType: ImageMediaType } {
  if (config.screen.format === 'jpeg') {
    return { data: img.toJPEG(config.screen.jpegQuality), mediaType: 'image/jpeg' };
  }
  return { data: img.toPNG(), mediaType: 'image/png' };
}

async function saveForDebug(shot: ScreenShot): Promise<void> {
  try {
    const dir = join(app.getPath('userData'), 'logs', 'screenshots');
    await mkdir(dir, { recursive: true });
    const ext = shot.mediaType === 'image/png' ? 'png' : 'jpg';
    await writeFile(join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`), shot.data);
  } catch (err) {
    log.warn('could not save debug screenshot', { err: String(err) });
  }
}
