// Preload: exposes a small, typed API on window.buddy. Renderers get no
// direct access to Node or ipcRenderer.

import type { LocalModelsView } from '../shared/localModels';
import type { SettingsView } from '../shared/settings';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC,
  type ActionLogEntry,
  type HistoryEntry,
  type SpeedSummary,
  type BuddyApi,
  type BuddyState,
  type ControlState,
  type CursorPoint,
  type HotkeyState,
  type PcmChunk,
  type PointTarget,
  type TurnRef,
} from '../shared/ipc';
import type { PermissionId, PermissionReport } from '../shared/permissions';
import type { SecretId, SecretStatus } from '../shared/secrets';

function subscribe<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, value: T) => cb(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

function subscribeEmpty(channel: string, cb: () => void): () => void {
  const listener = () => cb();
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: BuddyApi = {
  platform: process.platform,
  permissions: {
    get: () => ipcRenderer.invoke(IPC.permissionsGet) as Promise<PermissionReport>,
    request: (id: PermissionId) =>
      ipcRenderer.invoke(IPC.permissionsRequest, id) as Promise<PermissionReport>,
    openSettings: (id: PermissionId) =>
      ipcRenderer.invoke(IPC.permissionsOpenSettings, id) as Promise<void>,
  },
  secrets: {
    status: () => ipcRenderer.invoke(IPC.secretsStatus) as Promise<SecretStatus[]>,
    set: (id: SecretId, value: string) =>
      ipcRenderer.invoke(IPC.secretsSet, id, value) as Promise<SecretStatus[]>,
  },
  app: {
    relaunch: () => ipcRenderer.invoke(IPC.appRelaunch) as Promise<void>,
  },
  history: {
    list: () => ipcRenderer.invoke(IPC.historyList) as Promise<HistoryEntry[]>,
    clear: () => ipcRenderer.invoke(IPC.historyClear) as Promise<void>,
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet) as Promise<SettingsView>,
    set: (change) => ipcRenderer.invoke(IPC.settingsSet, change) as Promise<SettingsView>,
    onChanged: (cb) => subscribeEmpty(IPC.settingsChanged, cb),
  },
  models: {
    status: () => ipcRenderer.invoke(IPC.modelsStatus) as Promise<LocalModelsView>,
    download: () => ipcRenderer.invoke(IPC.modelsDownload) as Promise<void>,
    cancel: () => ipcRenderer.invoke(IPC.modelsCancel) as Promise<void>,
    remove: () => ipcRenderer.invoke(IPC.modelsRemove) as Promise<void>,
    onChanged: (cb) => subscribe<LocalModelsView>(IPC.modelsChanged, cb),
  },
  onShowSection: (cb) => subscribe<string>(IPC.panelShowSection, cb),
  speed: {
    summary: () => ipcRenderer.invoke(IPC.speedSummary) as Promise<SpeedSummary>,
    run: () => ipcRenderer.invoke(IPC.speedRun) as Promise<void>,
    onProgress: (cb) => subscribe<string>(IPC.speedProgress, cb),
    onShow: (cb) => subscribeEmpty(IPC.panelShowSpeed, cb),
  },
  actions: {
    list: () => ipcRenderer.invoke(IPC.actionsList) as Promise<ActionLogEntry[]>,
    openFile: () => ipcRenderer.invoke(IPC.actionsOpenFile) as Promise<void>,
    onShow: (cb) => subscribeEmpty(IPC.panelShowLog, cb),
  },
  hotkey: {
    onState: (cb) => subscribe<HotkeyState>(IPC.hotkeyState, cb),
  },
  overlay: {
    onCursor: (cb) => subscribe<CursorPoint>(IPC.overlayCursor, cb),
    onDebug: (cb) => subscribe<boolean>(IPC.overlayDebug, cb),
    onState: (cb) => subscribe<BuddyState>(IPC.buddyState, cb),
    onPoint: (cb) => subscribe<PointTarget>(IPC.buddyPoint, cb),
    onClearPoints: (cb) => subscribeEmpty(IPC.buddyClearPoints, cb),
    onControl: (cb) => subscribe<ControlState>(IPC.controlState, cb),
    stop: () => ipcRenderer.send(IPC.controlStop),
  },
  mic: {
    onStart: (cb) => subscribe<TurnRef>(IPC.micStart, cb),
    onStop: (cb) => subscribeEmpty(IPC.micStop, cb),
    sendFrame: (pcm) => ipcRenderer.send(IPC.micFrame, pcm),
    reportError: (message) => ipcRenderer.send(IPC.micError, message),
  },
  audio: {
    onPlay: (cb) => subscribe<PcmChunk>(IPC.audioPlay, cb),
    onEndOfStream: (cb) => subscribe<TurnRef>(IPC.audioEndOfStream, cb),
    onStop: (cb) => subscribeEmpty(IPC.audioStop, cb),
    reportStarted: (t) => ipcRenderer.send(IPC.audioStarted, t),
    reportFinished: (t) => ipcRenderer.send(IPC.audioFinished, t),
    reportPlaying: (playing) => ipcRenderer.send(IPC.audioPlaying, playing === true),
  },
};

contextBridge.exposeInMainWorld('buddy', api);
