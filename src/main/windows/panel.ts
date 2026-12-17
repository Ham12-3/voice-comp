// The panel window: permissions screen now, settings later. Closing it hides
// it; the app keeps running in the menu bar.

import { app, BrowserWindow } from 'electron';
import { loadPage, preloadPath } from './load';

export class Panel {
  private win: BrowserWindow | undefined;
  private quitting = false;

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

  private async create(): Promise<void> {
    const win = new BrowserWindow({
      width: 520,
      height: 520,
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
    this.win = win;
    await loadPage(win, 'panel');
  }
}
