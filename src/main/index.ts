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
import { SettingsStore } from './settings';
import { SettingsViewBuilder } from './settingsView';
import { ModelStore, TOTAL_BYTES } from './voice/local/models';
import { LocalAvailability } from './voice/providers';
import type { LocalModelsView } from '../shared/localModels';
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
  const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'), config);
  await settings.load();
  const models = new ModelStore(join(app.getPath('userData'), 'models'));
  const local = new LocalAvailability(models);
  await local.refresh();
  const settingsView = new SettingsViewBuilder(settings, local);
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
        'It takes about a minute and uses your keys: about 24 small Claude calls (9 on Sonnet), a few seconds of Deepgram audio and a few hundred ElevenLabs characters. Roughly 5 to 10 cents in all. Test audio comes from the built-in voice; nothing is recorded.',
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

  registerIpc({
    actionLog,
    speed: {
      summary: async () => {
        const s = summarize(assistant ? await assistant.timings.recent() : []);
        return lastSpeedTest ? { ...s, lastTest: lastSpeedTest } : s;
      },
      run: () => speedTest(),
    },
    history: {
      list: () => assistant?.conversation.list() ?? [],
      clear: () => assistant?.clearConversation(),
    },
    settings: {
      get: () => settingsView.build(),
      set: (change) => {
        settings.set(change);
        return settingsView.build();
      },
    },
    models: {
      status: () => modelsView(),
      download: () => startDownload(),
      cancel: () => downloadAbort?.abort(),
      remove: async () => {
        downloadAbort?.abort();
        await models.remove();
        await afterModelsChanged();
      },
    },
  });

  // ---------- free on-device models ----------
  let downloadAbort: AbortController | undefined;
  let progress: LocalModelsView['progress'];
  let downloadError: string | undefined;
  const modelsView = async (): Promise<LocalModelsView> => {
    const list = await models.status();
    return {
      models: list,
      totalBytes: TOTAL_BYTES,
      allInstalled: list.every((m) => m.installed),
      ...(progress ? { progress } : {}),
      ...(downloadError ? { error: downloadError } : {}),
    };
  };
  const pushModels = async () => panel.send(IPC.modelsChanged, await modelsView());
  const afterModelsChanged = async () => {
    await local.refresh();
    assistant?.warmLocal();
    tray.refresh();
    panel.send(IPC.settingsChanged);
    await pushModels();
  };
  const startDownload = () => {
    if (models.busy) return;
    downloadAbort = new AbortController();
    downloadError = undefined;
    let last = 0;
    void models
      .download((p) => {
        progress = p;
        const now = Date.now();
        if (now - last > 250 || p.phase === 'unpacking') {
          last = now;
          void pushModels();
        }
      }, downloadAbort.signal)
      .catch((err: unknown) => {
        downloadError = downloadAbort?.signal.aborted ? 'Download cancelled.' : err instanceof Error ? err.message : String(err);
        log.warn('model download failed', { err: String(err) });
      })
      .finally(() => {
        progress = undefined;
        downloadAbort = undefined;
        void afterModelsChanged();
      });
    void pushModels();
  };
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
    openSettings: () => void panel.show().then(() => panel.send(IPC.panelShowSection, 'settings')),
    openHistory: () => void panel.show().then(() => panel.send(IPC.panelShowSection, 'history')),
    openActionLog: () =>
      void panel.show().then(() => panel.send(IPC.panelShowLog)),
    runPointingTest: () => void pointingTest(),
    runSpeedTest: () => void speedTest(),
    openSpeed: () => void panel.show().then(() => panel.send(IPC.panelShowSpeed)),
    settings: () => settings.get(),
    set: (change) => settings.set(change),
  });

  await overlay.create();
  allowMicrophoneFor(() => overlay.window?.webContents);
  tray.create();

  let hotkeyState: HotkeyState = 'not-running';
  assistant = createAssistant(
    overlay,
    actionLog,
    {
    onHotkeyState: (s) => {
      hotkeyState = s;
      panel.send(IPC.hotkeyState, s);
    },
      // It turned itself off: save that, so the menu and panel agree.
      onHandsFreeOff: () => settings.set({ handsFree: false }),
    },
    models,
    local,
  );
  const hotkeys = assistant.hotkeys;
  const live = assistant;

  // Apply each change as it happens, and keep the menu and panel in step.
  settings.onChange((changed) => {
    if (changed.includes('hotkey')) hotkeys.setPreset(config.hotkey.preset);
    if (changed.some((k) => k === 'sttProvider' || k === 'voiceProvider' || k === 'muted')) live.warmLocal();
    // Hands-free listens with the provider it started with: restart it.
    if (changed.includes('sttProvider') && config.handsFree.enabled && !changed.includes('handsFree')) {
      live.setHandsFree(false);
      const why = live.setHandsFree(true);
      if (why) settings.set({ handsFree: false });
    }
    if (changed.includes('handsFree')) {
      const why = live.setHandsFree(config.handsFree.enabled);
      if (why && config.handsFree.enabled) {
        settings.set({ handsFree: false });
        void dialog.showMessageBox({ type: 'warning', message: 'Hands-free is off', detail: why });
      }
    }
    tray.refresh();
    panel.send(IPC.settingsChanged);
  });
  if (config.handsFree.enabled) {
    // Saved as on: start it once the hotkey hook and mic are ready.
    const why = live.setHandsFree(true);
    if (why) settings.set({ handsFree: false });
  }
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
