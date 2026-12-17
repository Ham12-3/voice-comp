// Registers the main-process side of invoke-style IPC. Input from renderers
// is validated here, because renderers are treated as untrusted.

import { app, ipcMain } from 'electron';
import { IPC } from '../shared/ipc';
import { PERMISSION_ORDER, type PermissionId } from '../shared/permissions';
import { isSecretId } from '../shared/secrets';
import { getPermissionReport, openPermissionSettings, requestPermission } from './permissions';
import { secretStatus, setSecret } from './secrets';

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
  ipcMain.handle(IPC.secretsStatus, () => secretStatus());
  ipcMain.handle(IPC.secretsSet, async (_e, id: unknown, value: unknown) => {
    if (!isSecretId(id)) throw new Error(`Unknown key: ${String(id)}`);
    if (typeof value !== 'string' || value.length > 4096) throw new Error('Invalid key value');
    await setSecret(id, value);
    return secretStatus();
  });
}
