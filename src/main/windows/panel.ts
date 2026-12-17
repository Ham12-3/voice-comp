// The panel window: permissions and settings. Closing it hides it; the app
// keeps running in the menu bar.

import { app, BrowserWindow } from 'electron';
import { loadPage, preloadPath } from './load';

export class Panel {
  private win: BrowserWindow | undefined;
  private quitting = false;
  private readonly loadListeners: Array<() => void> = [];

  constructor() {
    app.on('before-quit', () => {
      this.quitting = true;
    });
  }

  async show(): Promise<void> {
    if (!this.win || this.win.isDestroyed()) await this.create();
    const win = this.win!;
    win.show();
    win.focus();
    // Menu bar apps are not frontmost by default.
    app.focus({ steal: true });
  }

  /** Runs every time the panel page (re)loads, to push current state to it. */
  onLoad(listener: () => void): void {
    this.loadListeners.push(listener);
  }

  send(channel: string, payload?: unknown): void {
    const wc = this.win?.webContents;
    if (wc && !wc.isDestroyed()) wc.send(channel, payload);
  }

  private async create(): Promise<void> {
    const win = new BrowserWindow({
      width: 540,
      height: 760,
      useContentSize: true,
      show: false,
      resizable: false,
      fullscreenable: false,
      title: 'Voice Buddy',
      backgroundColor: '#14161a',
      webPreferences: {
        preload: preloadPath(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.on('close', (e) => {
      if (this.quitting) return;
      e.preventDefault();
      win.hide();
    });
    win.webContents.on('did-finish-load', () => {
      for (const l of this.loadListeners) l();
    });
    this.win = win;
    await loadPage(win, 'panel');
  }
}
