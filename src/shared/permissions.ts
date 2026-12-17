// Pure permission types and helpers. No Electron imports, so this file is
// shared by main, preload, renderer and unit tests.

export type PermissionId = 'screen' | 'accessibility' | 'microphone';

/**
 * - granted: ready to use
 * - missing: never asked, or user has not decided yet
 * - denied: user said no (or macOS blocked it); must be fixed in Settings
 * - restricted: blocked by policy (MDM, parental controls)
 * - not-needed: this OS does not require it
 */
export type PermissionStatus = 'granted' | 'missing' | 'denied' | 'restricted' | 'not-needed';

export interface PermissionInfo {
  id: PermissionId;
  label: string;
  why: string;
  status: PermissionStatus;
  /** True when the OS only applies a change after the app restarts. */
  needsRestartAfterGrant: boolean;
  /** True when the app can show the OS prompt itself. */
  canRequest: boolean;
}

export interface PermissionReport {
  platform: string;
  permissions: PermissionInfo[];
  allGranted: boolean;
  checkedAt: number;
}

export const PERMISSION_COPY: Record<PermissionId, { label: string; why: string }> = {
  screen: {
    label: 'Screen Recording',
    why: 'So the buddy can see your screen when you ask it something.',
  },
  accessibility: {
    label: 'Accessibility',
    why: 'So the push-to-talk hotkey works everywhere, and so Do mode can move the mouse and type.',
  },
  microphone: {
    label: 'Microphone',
    why: 'So the buddy can hear you while you hold the hotkey.',
  },
};

export const PERMISSION_ORDER: readonly PermissionId[] = ['microphone', 'screen', 'accessibility'];

/** Maps Electron's systemPreferences.getMediaAccessStatus() value to our status. */
export function mapMediaStatus(raw: string): PermissionStatus {
  switch (raw) {
    case 'granted':
      return 'granted';
    case 'denied':
      return 'denied';
    case 'restricted':
      return 'restricted';
    case 'not-determined':
      return 'missing';
    default:
      // 'unknown' or anything new: treat as not ready so the user sees it.
      return 'missing';
  }
}

export function isReady(status: PermissionStatus): boolean {
  return status === 'granted' || status === 'not-needed';
}

export function allReady(perms: readonly PermissionInfo[]): boolean {
  return perms.every((p) => isReady(p.status));
}

/** macOS System Settings deep links. */
export const MAC_SETTINGS_URLS: Record<PermissionId, string> = {
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
};

/** Windows Settings deep links. Only the microphone has a privacy toggle. */
export const WIN_SETTINGS_URLS: Partial<Record<PermissionId, string>> = {
  microphone: 'ms-settings:privacy-microphone',
};

export function settingsUrlFor(platform: string, id: PermissionId): string | undefined {
  if (platform === 'darwin') return MAC_SETTINGS_URLS[id];
  if (platform === 'win32') return WIN_SETTINGS_URLS[id];
  return undefined;
}
