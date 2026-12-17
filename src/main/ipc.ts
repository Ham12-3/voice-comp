// Registers the main-process side of IPC. Input from renderers is validated
// here, because renderers are treated as untrusted.

import { app, ipcMain } from 'electron';
import { IPC } from '../shared/ipc';
import { PERMISSION_ORDER, type PermissionId } from '../shared/permissions';
import { getPermissionReport, openPermissionSettings, requestPermission } from './permissions';

function asPermissionId(value: unknown): PermissionId {
  if (typeof value === 'string' && (PERMISSION_ORDER as readonly string[]).includes(value)) {
    return value as PermissionId;
  }
  throw new Error(`Unknown permission: ${String(value)}`);
}

export function registerIpc(): void {
  ipcMain.handle(IPC.permissionsGet, () => getPermissionReport());
  ipcMain.handle(IPC.permissionsRequest, (_e, id: unknown) => requestPermission(asPermissionId(id)));
  ipcMain.handle(IPC.permissionsOpenSettings, (_e, id: unknown) =>
    openPermissionSettings(asPermissionId(id)),
  );
  ipcMain.handle(IPC.appRelaunch, () => {
    app.relaunch();
    app.exit(0);
  });
}
