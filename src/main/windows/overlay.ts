// The overlay: a transparent, click-through, always-on-top window that covers
// the display under the cursor. It draws the buddy, and later captions, the
// "AI in control" border and the Stop button.

import { BrowserWindow, screen, type Display } from 'electron';
import { IPC, type CursorPoint } from '../../shared/ipc';
import { config } from '../config';
import { createLogger } from '../logger';
import { loadPage, preloadPath } from './load';

const log = createLogger('overlay');
const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

export class Overlay {
  private win: BrowserWindow | undefined;
  private displayId: number | undefined;
  private timer: NodeJS.Timeout | undefined;
  private lastSent: CursorPoint | undefined;
  private debug = config.overlay.debugBorder;

  async create(): Promise<void> {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const win = new BrowserWindow({
      ...display.bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      enableLargerThanScreen: true,
      hiddenInMissionControl: true,
      // macOS 'panel' floats over full-screen apps; Windows 'toolbar' keeps it
      // out of Alt+Tab.
      ...(isMac ? { type: 'panel' } : isWin ? { type: 'toolbar' } : {}),
      webPreferences: {
        preload: preloadPath(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false,
        // The overlay never gets a click, so audio must play without one.
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    this.win = win;
    this.displayId = display.id;

    // Clicks and typing go straight through to the apps underneath.
    // `forward` keeps mouse-move events coming, for hover on the later Stop button.
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    // Keeps the overlay out of screenshots. Windows only: on macOS 15+ it is
    // unreliable (and can show as a black box), so on macOS we will hide the
    // overlay while each screenshot is taken instead (M2).
    if (isWin) win.setContentProtection(true);

    win.webContents.on('did-finish-load', () => {
      win.webContents.send(IPC.overlayDebug, this.debug);
      this.lastSent = undefined;
    });
    win.on('closed', () => {
      this.stopTracking();
      this.win = undefined;
    });

    await loadPage(win, 'overlay');
    win.showInactive();
    this.startTracking();
    log.info('created', { display: display.id, bounds: display.bounds });

    screen.on('display-removed', () => this.followCursorDisplay(true));
    screen.on('display-added', () => this.followCursorDisplay(true));
    screen.on('display-metrics-changed', () => this.followCursorDisplay(true));
  }

  get window(): BrowserWindow | undefined {
    return this.win;
  }

  isVisible(): boolean {
    return this.win?.isVisible() ?? false;
  }

  show(): void {
    this.win?.showInactive();
  }

  hide(): void {
    this.win?.hide();
  }

  setDebug(on: boolean): void {
    this.debug = on;
    this.win?.webContents.send(IPC.overlayDebug, on);
  }

  get debugOn(): boolean {
    return this.debug;
  }

  destroy(): void {
    this.stopTracking();
    this.win?.destroy();
    this.win = undefined;
  }

  private startTracking(): void {
    const intervalMs = Math.max(8, Math.round(1000 / config.overlay.cursorPollHz));
    this.timer = setInterval(() => this.tick(), intervalMs);
  }

  private stopTracking(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private tick(): void {
    const win = this.win;
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const cursor = screen.getCursorScreenPoint();
    const display = this.followCursorDisplay(false, cursor);
    const local = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y };
    if (this.lastSent && this.lastSent.x === local.x && this.lastSent.y === local.y) return;
    this.lastSent = local;
    win.webContents.send(IPC.overlayCursor, local);
  }

  /** Moves the overlay to the display under the cursor when that changes. */
  private followCursorDisplay(force: boolean, cursor = screen.getCursorScreenPoint()): Display {
    const display = screen.getDisplayNearestPoint(cursor);
    const win = this.win;
    if (win && !win.isDestroyed() && (force || display.id !== this.displayId)) {
      this.displayId = display.id;
      win.setBounds(display.bounds);
      this.lastSent = undefined;
      log.debug('moved to display', { display: display.id, bounds: display.bounds });
    }
    return display;
  }
}
