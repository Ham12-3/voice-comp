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
import { numberScreens, pickScreens, screenAt } from './screens';
import type { ImageMediaType, ImageOut, ScreenInfo, ScreenPort, ScreenSet, ScreenShot } from './types';

const log = createLogger('screen');

/** Runs fn with the overlay hidden so the buddy never appears in a screenshot. */
export type HideOverlay = <T>(fn: () => Promise<T>) => Promise<T>;

export class ScreenService implements ScreenPort {
  constructor(private readonly hideOverlay: HideOverlay) {}

  available(): boolean {
    if (process.platform !== 'darwin') return true;
    return systemPreferences.getMediaAccessStatus('screen') === 'granted';
  }

  async capture(displayId?: number): Promise<ScreenShot> {
    const started = performance.now();
    const cursor = screen.getCursorScreenPoint();
    const display =
      (displayId !== undefined ? screen.getAllDisplays().find((d) => d.id === displayId) : undefined) ??
      screen.getDisplayNearestPoint(cursor);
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

    const shot = this.makeShot(source.thumbnail, target, display.id, display.bounds, cursor, started);
    const all = this.screens();
    const number = all.length > 1 ? all.find((x) => x.displayId === display.id)?.number : undefined;
    if (number !== undefined) shot.screen = number;
    return shot;
  }

  private makeShot(
    thumbnail: NativeImage,
    target: { width: number; height: number },
    displayId: number,
    bounds: { x: number; y: number; width: number; height: number },
    cursor: { x: number; y: number },
    started: number,
  ): ScreenShot {
    const { data, mediaType } = encode(fitImage(thumbnail, target));
    const size = imageSize(data);
    if (!size) throw new Error('Could not read the screenshot size');
    if (!fitsAllModelTiers(size.width, size.height)) {
      log.warn('screenshot is larger than the model limits', size);
    }
    const shot: ScreenShot = {
      data,
      mediaType,
      width: size.width,
      height: size.height,
      displayId,
      bounds: { ...bounds },
      scale: size.width / bounds.width,
      captureMs: Math.round(performance.now() - started),
    };
    const pointer = screenToImage(cursor, shot);
    if (pointer) shot.cursor = pointer;
    log.debug('captured', { display: displayId, size, bytes: data.length, ms: shot.captureMs });
    if (config.debug.saveScreenshots) void saveForDebug(shot);
    return shot;
  }

  screens(): ScreenInfo[] {
    return numberScreens(screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds })));
  }

  /**
   * Every screen (up to config.screen.maxScreens, always including the
   * pointer's) in one capture call: desktopCapturer grabs all screens anyway,
   * and fits each into the size asked for, keeping its shape.
   */
  async captureAll(): Promise<ScreenSet> {
    const started = performance.now();
    const cursor = screen.getCursorScreenPoint();
    const all = this.screens();
    const pointer = screenAt(all, cursor);
    const chosen = pickScreens(all, pointer?.displayId, config.screen.maxScreens);
    const targets = chosen.map((s) => fitWithin(s.bounds.width, s.bounds.height, config.screen.maxLongEdge));
    const box = {
      width: Math.max(...targets.map((t) => t.width)),
      height: Math.max(...targets.map((t) => t.height)),
    };
    const sources = await this.hideOverlay(() => desktopCapturer.getSources({ types: ['screen'], thumbnailSize: box }));
    const many = all.length > 1;
    const shots: ScreenShot[] = [];
    chosen.forEach((info, i) => {
      const source =
        sources.find((src) => src.display_id === String(info.displayId)) ?? (sources.length === 1 && chosen.length === 1 ? sources[0] : undefined);
      if (!source || source.thumbnail.isEmpty()) {
        log.warn('no capture for a screen', { screen: info.number, display: info.displayId });
        return;
      }
      const shot = this.makeShot(source.thumbnail, targets[i]!, info.displayId, info.bounds, cursor, started);
      if (many) shot.screen = info.number;
      shots.push(shot);
    });
    if (shots.length === 0) throw new Error('The screen capture was empty. Check the Screen Recording permission.');
    const p = shots.findIndex((s) => s.displayId === pointer?.displayId);
    log.debug('captured all', { screens: shots.map((s) => s.screen ?? 1), ms: Math.round(performance.now() - started) });
    return { shots, pointer: Math.max(0, p), screens: all };
  }

  async zoom(shot: ScreenShot, region: [number, number, number, number]): Promise<ImageOut> {
    const display = screen.getAllDisplays().find((d) => d.id === shot.displayId);
    if (!display) throw new Error('That display is no longer connected');
    const [x0, y0, x1, y1] = region.map((v) => Math.round(v)) as [number, number, number, number];
    const left = Math.max(0, Math.min(x0, x1));
    const top = Math.max(0, Math.min(y0, y1));
    const right = Math.min(shot.width, Math.max(x0, x1));
    const bottom = Math.min(shot.height, Math.max(y0, y1));
    if (right - left < 4 || bottom - top < 4) throw new Error('Zoom region is too small or outside the screen');

    // Capture at the display's full physical resolution, then crop.
    const physical = {
      width: Math.round(display.bounds.width * display.scaleFactor),
      height: Math.round(display.bounds.height * display.scaleFactor),
    };
    const sources = await this.hideOverlay(() =>
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: physical }),
    );
    const source = sources.find((s) => s.display_id === String(display.id)) ?? (sources.length === 1 ? sources[0] : undefined);
    if (!source || source.thumbnail.isEmpty()) throw new Error('Zoom capture failed');
    const full = source.thumbnail;
    const k = full.getSize().width / shot.width; // screenshot px -> full-res px
    const crop = full.crop({
      x: Math.round(left * k),
      y: Math.round(top * k),
      width: Math.round((right - left) * k),
      height: Math.round((bottom - top) * k),
    });
    const c = crop.getSize();
    const fit = Math.min(shot.width / c.width, shot.height / c.height);
    const out = crop.resize({ width: Math.round(c.width * fit), height: Math.round(c.height * fit), quality: 'best' });
    const { data, mediaType } = encode(out);
    const size = imageSize(data) ?? out.getSize();
    return { data, mediaType, width: size.width, height: size.height };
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
