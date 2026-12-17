import type { BrowserWindow } from 'electron';
import { join } from 'node:path';

export type RendererPage = 'overlay' | 'panel';

/** Loads a renderer page from the Vite dev server in dev, or from disk when built. */
export function loadPage(win: BrowserWindow, page: RendererPage): Promise<void> {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) return win.loadURL(`${devUrl}/${page}/index.html`);
  return win.loadFile(join(__dirname, `../renderer/${page}/index.html`));
}

export function preloadPath(): string {
  return join(__dirname, '../preload/index.js');
}
