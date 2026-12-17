// App entry: single instance, menu bar app, overlay + tray + panel, and the
// voice assistant (hotkey -> STT -> Claude -> TTS).

import { app, dialog, session, shell, type WebContents } from 'electron';
import { join } from 'node:path';
import { IPC, type HotkeyState } from '../shared/ipc';
import { describeClaudeError } from './agent/claudeClient';
import { ActionLog } from './actionLog';
import { createAssistant, type Assistant } from './assistant';
import { config } from './config';
import { registerIpc } from './ipc';
import { createLogger, initLogger } from './logger';
import { getPermissionReport } from './permissions';
import { describeReport, runPointingTest } from './screen/calibration';
import { runSpeedTest } from './speed/speedTest';
import { summarize } from './speed/stats';
import { loadSecrets } from './secrets';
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

  await loadSecrets();
  const actionLog = new ActionLog(join(app.getPath('userData'), 'logs'));
  const overlay = new Overlay();
  const panel = new Panel();
  let assistant: Assistant | undefined;
  let testing = false;
  let lastSpeedTest: string | undefined;

  const speedTest = async () => {
    if (testing || !assistant) return;
    await panel.show();
    panel.send(IPC.panelShowSpeed);
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Run speed test', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: 'Run the speed test?',
      detail:
        'It takes about a minute and uses your keys: about 24 small Claude calls (9 on Sonnet), a few seconds of Deepgram audio and a few hundred ElevenLabs characters. Roughly 5 to 10 cents in all. Test audio comes from the macOS voice; nothing is recorded.',
    });
    if (response !== 0) return;
    testing = true;
    const progress = (text: string) => panel.send(IPC.speedProgress, text);
    try {
      const report = await runSpeedTest({ ...assistant.speedDeps(), progress });
      lastSpeedTest = `${new Date(report.ts).toLocaleString()}\n\n${report.text}`;
      progress('');
      app.focus({ steal: true });
      await dialog.showMessageBox({ type: 'info', message: 'Speed test', detail: report.text });
    } catch (err) {
      log.error('speed test failed', { err: String(err) });
      progress(`Speed test failed: ${describeClaudeError(err)}`);
    } finally {
      testing = false;
    }
  };

  registerIpc(actionLog, {
    summary: async () => {
      const s = summarize(assistant ? await assistant.timings.recent() : []);
      return lastSpeedTest ? { ...s, lastTest: lastSpeedTest } : s;
    },
    run: () => speedTest(),
  });
  const pointingTest = async () => {
    if (testing || !assistant) return;
    testing = true;
    try {
      const report = await runPointingTest(assistant.claude);
      app.focus({ steal: true });
      await dialog.showMessageBox({ type: 'info', message: 'Pointing test', detail: describeReport(report) });
    } catch (err) {
      log.error('pointing test failed', { err: String(err) });
      app.focus({ steal: true });
      dialog.showErrorBox('Pointing test failed', `${describeClaudeError(err)}\n\n${String(err)}`);
    } finally {
      testing = false;
    }
  };
  const tray = new AppTray({
    isOverlayVisible: () => overlay.isVisible(),
    setOverlayVisible: (on) => (on ? overlay.show() : overlay.hide()),
    isDebugBorderOn: () => overlay.debugOn,
    setDebugBorder: (on) => {
      config.overlay.debugBorder = on;
      overlay.setDebug(on);
    },
    openPermissions: () => void panel.show(),
    openActionLog: () =>
      void panel.show().then(() => panel.send(IPC.panelShowLog)),
    runPointingTest: () => void pointingTest(),
    runSpeedTest: () => void speedTest(),
    openSpeed: () => void panel.show().then(() => panel.send(IPC.panelShowSpeed)),
    getMode: () => config.mode.setting,
    setMode: (mode) => {
      config.mode.setting = mode;
    },
    isJpeg: () => config.screen.format === 'jpeg',
    setJpeg: (on) => {
      config.screen.format = on ? 'jpeg' : 'png';
    },
    isFastDo: () => config.do.fast,
    setFastDo: (on) => {
      config.do.fast = on;
    },
  });

  await overlay.create();
  allowMicrophoneFor(() => overlay.window?.webContents);
  tray.create();

  let hotkeyState: HotkeyState = 'not-running';
  assistant = createAssistant(overlay, actionLog, (s) => {
    hotkeyState = s;
    panel.send(IPC.hotkeyState, s);
  });
  const hotkeys = assistant.hotkeys;
  hotkeyState = hotkeys.running ? 'idle' : 'not-running';
  panel.onLoad(() => panel.send(IPC.hotkeyState, hotkeys.running ? hotkeyState : 'not-running'));

  app.on('second-instance', () => void panel.show());
  // Tray app: closing windows does not quit.
  app.on('window-all-closed', () => undefined);
  const running = assistant;
  app.on('will-quit', () => {
    running.stop();
    overlay.destroy();
    tray.destroy();
  });

  // First run, or anything missing: show the panel.
  const report = getPermissionReport();
  log.info('permissions', report.permissions.map((p) => `${p.id}=${p.status}`));
  if (!report.allGranted) await panel.show();
}

/** Only the overlay may use the microphone, and only audio. */
function allowMicrophoneFor(getOverlay: () => WebContents | undefined): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const isOverlay = wc === getOverlay();
    const audioOnly =
      'mediaTypes' in details &&
      Array.isArray(details.mediaTypes) &&
      details.mediaTypes.every((t) => t === 'audio');
    callback(isOverlay && permission === 'media' && audioOnly);
  });
  ses.setPermissionCheckHandler((wc, permission) => wc === getOverlay() && permission === 'media');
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
