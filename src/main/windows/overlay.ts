// The overlay: a transparent, click-through, always-on-top window that covers
// the display under the cursor. It draws the buddy, and later captions, the
// "AI in control" border and the Stop button.

import { BrowserWindow, screen, type Display } from 'electron';
import { IPC, STOP_BUTTON, type ControlState, type CursorPoint, type PointTarget } from '../../shared/ipc';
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
  /** While pointing, stay on the pointed-at display until this time. */
  private pinnedUntil = 0;
  private hiders = 0;
  private control = false;
  /** Do mode: the display the agent is working on (border and Stop button go there). */
  private focusId: number | undefined;
  private interactive = false;
  /** False while the agent is moving the mouse, so its clicks pass through. */
  private userMayClick: () => boolean = () => true;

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
    // overlay while each screenshot is taken instead (withHidden).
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

  /**
   * Runs fn with the overlay invisible, so screenshots never show the buddy.
   * Windows uses content protection instead, so it skips this.
   */
  async withHidden<T>(fn: () => Promise<T>): Promise<T> {
    const win = this.win;
    if (isWin || !win || win.isDestroyed() || !win.isVisible()) return fn();
    this.hiders++;
    win.setOpacity(0);
    try {
      await new Promise((r) => setTimeout(r, config.screen.hideSettleMs));
      return await fn();
    } finally {
      if (--this.hiders === 0 && !win.isDestroyed()) win.setOpacity(1);
    }
  }

  /** Flies the buddy to a global screen point and shows a label there. */
  pointAt(global: { x: number; y: number }, label: string): void {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    const display = screen.getDisplayNearestPoint({ x: Math.round(global.x), y: Math.round(global.y) });
    if (display.id !== this.displayId) {
      this.displayId = display.id;
      win.setBounds(display.bounds);
      this.lastSent = undefined;
    }
    this.pinnedUntil = Date.now() + 15_000;
    const target: PointTarget = {
      x: global.x - display.bounds.x,
      y: global.y - display.bounds.y,
      label: label.slice(0, 60),
    };
    win.webContents.send(IPC.buddyPoint, target);
  }

  /** The answer is over: follow the cursor's display again shortly. */
  releaseSoon(): void {
    if (this.pinnedUntil > 0) this.pinnedUntil = Math.min(this.pinnedUntil, Date.now() + 4000);
  }

  /** Back to following the cursor. */
  clearPoints(): void {
    this.pinnedUntil = 0;
    this.win?.webContents.send(IPC.buddyClearPoints);
  }

  /** Do mode: keep the overlay on the display the agent works on, until control ends. */
  focusDisplay(displayId: number): void {
    this.focusId = displayId;
    this.moveTo(displayId);
  }

  /** Do mode: show the "AI in control" border and the Stop button. */
  setControl(state: ControlState, userMayClick?: () => boolean): void {
    if (userMayClick) this.userMayClick = userMayClick;
    this.control = state !== 'off';
    if (!this.control) {
      this.setInteractive(false);
      this.focusId = undefined;
    } else if (this.focusId !== undefined) {
      this.moveTo(this.focusId);
    }
    this.win?.webContents.send(IPC.controlState, state);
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

  private setInteractive(on: boolean): void {
    const win = this.win;
    if (on === this.interactive || !win || win.isDestroyed()) return;
    this.interactive = on;
    win.setIgnoreMouseEvents(!on, { forward: true });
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
    // The overlay takes clicks only over the Stop button, and only from you.
    if (this.control) {
      const b = display.bounds;
      const left = (b.width - STOP_BUTTON.width) / 2;
      const top = b.height - STOP_BUTTON.bottomOffset - STOP_BUTTON.height;
      const over =
        local.x >= left && local.x <= left + STOP_BUTTON.width && local.y >= top && local.y <= top + STOP_BUTTON.height;
      this.setInteractive(over && this.userMayClick());
    }
    if (this.lastSent && this.lastSent.x === local.x && this.lastSent.y === local.y) return;
    this.lastSent = local;
    win.webContents.send(IPC.overlayCursor, local);
  }

  private moveTo(displayId: number): void {
    const win = this.win;
    const display = screen.getAllDisplays().find((d) => d.id === displayId);
    if (!win || win.isDestroyed() || !display || display.id === this.displayId) return;
    this.displayId = display.id;
    win.setBounds(display.bounds);
    this.lastSent = undefined;
    log.debug('moved to display', { display: display.id, bounds: display.bounds });
  }

  /** Moves the overlay to the display under the cursor when that changes. */
  private followCursorDisplay(force: boolean, cursor = screen.getCursorScreenPoint()): Display {
    if (this.control && this.focusId !== undefined) {
      const focused = screen.getAllDisplays().find((d) => d.id === this.focusId);
      if (focused) {
        if (force) this.moveTo(focused.id);
        return focused;
      }
    }
    const display = screen.getDisplayNearestPoint(cursor);
    const win = this.win;
    if (!force && Date.now() < this.pinnedUntil) {
      return screen.getAllDisplays().find((d) => d.id === this.displayId) ?? display;
    }
    if (win && !win.isDestroyed() && (force || display.id !== this.displayId)) {
      this.displayId = display.id;
      win.setBounds(display.bounds);
      this.lastSent = undefined;
      log.debug('moved to display', { display: display.id, bounds: display.bounds });
    }
    return display;
  }
}
