// App entry: single instance, menu bar app, overlay + tray + permissions panel.

import { app, shell } from 'electron';
import { join } from 'node:path';
import { config } from './config';
import { registerIpc } from './ipc';
import { createLogger, initLogger } from './logger';
import { getPermissionReport } from './permissions';
import { AppTray } from './tray';
import { Overlay } from './windows/overlay';
import { Panel } from './windows/panel';

const log = createLogger('app');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void start();
}

async function start(): Promise<void> {
  hardenWebContents();
  await app.whenReady();
  // Keep it a menu bar app: no Dock icon.
  if (process.platform === 'darwin') app.dock?.hide();
  initLogger(join(app.getPath('userData'), 'logs'));
  log.info('starting', {
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
  });

  registerIpc();

  const overlay = new Overlay();
  const panel = new Panel();
  const tray = new AppTray({
    isOverlayVisible: () => overlay.isVisible(),
    setOverlayVisible: (on) => (on ? overlay.show() : overlay.hide()),
    isDebugBorderOn: () => overlay.debugOn,
    setDebugBorder: (on) => {
      config.overlay.debugBorder = on;
      overlay.setDebug(on);
    },
    openPermissions: () => void panel.show(),
  });

  await overlay.create();
  tray.create();

  app.on('second-instance', () => void panel.show());
  // Tray app: closing windows does not quit.
  app.on('window-all-closed', () => undefined);
  app.on('will-quit', () => {
    overlay.destroy();
    tray.destroy();
  });

  // First run, or anything missing: show the permissions screen.
  const report = getPermissionReport();
  log.info('permissions', report.permissions.map((p) => `${p.id}=${p.status}`));
  if (!report.allGranted) await panel.show();
}

/** No navigation or new windows from any renderer. Links open in the browser. */
function hardenWebContents(): void {
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (event, url) => {
      const devUrl = process.env['ELECTRON_RENDERER_URL'];
      if (devUrl && url.startsWith(devUrl)) return;
      event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://')) void shell.openExternal(url);
      return { action: 'deny' };
    });
  });
}
