// IPC channel names and payload types. One place, so main and renderers agree.

import type { PermissionId, PermissionReport } from './permissions';

export const IPC = {
  // panel -> main (invoke)
  permissionsGet: 'permissions:get',
  permissionsRequest: 'permissions:request',
  permissionsOpenSettings: 'permissions:open-settings',
  appRelaunch: 'app:relaunch',
  // main -> overlay (send)
  overlayCursor: 'overlay:cursor',
  overlayDebug: 'overlay:debug',
} as const;

/** Cursor position in the overlay window's own coordinates (DIPs). */
export interface CursorPoint {
  x: number;
  y: number;
}

/** The API the preload script exposes on `window.buddy`. */
export interface BuddyApi {
  platform: string;
  permissions: {
    get(): Promise<PermissionReport>;
    request(id: PermissionId): Promise<PermissionReport>;
    openSettings(id: PermissionId): Promise<void>;
  };
  app: {
    relaunch(): Promise<void>;
  };
  overlay: {
    /** Returns an unsubscribe function. */
    onCursor(cb: (p: CursorPoint) => void): () => void;
    onDebug(cb: (on: boolean) => void): () => void;
  };
}
