// Preload: exposes a small, typed API on window.buddy. Renderers get no
// direct access to Node or ipcRenderer.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type BuddyApi, type CursorPoint } from '../shared/ipc';
import type { PermissionId, PermissionReport } from '../shared/permissions';

function subscribe<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, value: T) => cb(value);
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
  app: {
    relaunch: () => ipcRenderer.invoke(IPC.appRelaunch) as Promise<void>,
  },
  overlay: {
    onCursor: (cb) => subscribe<CursorPoint>(IPC.overlayCursor, cb),
    onDebug: (cb) => subscribe<boolean>(IPC.overlayDebug, cb),
  },
};

contextBridge.exposeInMainWorld('buddy', api);
