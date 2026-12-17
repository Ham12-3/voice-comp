// Reads and requests OS permissions. All Electron calls live here; the pure
// logic lives in src/shared/permissions.ts so it can be unit tested.

import { desktopCapturer, shell, systemPreferences } from 'electron';
import {
  PERMISSION_COPY,
  PERMISSION_ORDER,
  allReady,
  mapMediaStatus,
  settingsUrlFor,
  type PermissionId,
  type PermissionInfo,
  type PermissionReport,
  type PermissionStatus,
} from '../../shared/permissions';
import { createLogger } from '../logger';

const log = createLogger('permissions');
const platform = process.platform;

function readStatus(id: PermissionId): PermissionStatus {
  if (platform === 'darwin') {
    switch (id) {
      case 'microphone':
        return mapMediaStatus(systemPreferences.getMediaAccessStatus('microphone'));
      case 'screen':
        // macOS reports "denied" for Screen Recording until the user has
        // granted it, even if they were never asked. So anything but granted
        // is "missing", and Allow always shows the prompt or Settings.
        return systemPreferences.getMediaAccessStatus('screen') === 'granted' ? 'granted' : 'missing';
      case 'accessibility':
        return systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'missing';
    }
  }
  if (platform === 'win32') {
    // Windows has a microphone privacy switch; screen capture and input
    // control need no grant.
    if (id === 'microphone') {
      return mapMediaStatus(systemPreferences.getMediaAccessStatus('microphone'));
    }
    return 'not-needed';
  }
  return 'not-needed';
}

function info(id: PermissionId): PermissionInfo {
  const status = readStatus(id);
  return {
    id,
    ...PERMISSION_COPY[id],
    status,
    // macOS caches Screen Recording per process: a new grant only shows up
    // after the app restarts.
    needsRestartAfterGrant: platform === 'darwin' && id === 'screen',
    canRequest: platform === 'darwin' && status === 'missing',
  };
}

export function getPermissionReport(): PermissionReport {
  const permissions = PERMISSION_ORDER.map(info);
  return { platform, permissions, allGranted: allReady(permissions), checkedAt: Date.now() };
}

/**
 * Shows the OS prompt where macOS allows it. When it can't (already denied,
 * or no prompt exists), opens the matching Settings page instead.
 */
export async function requestPermission(id: PermissionId): Promise<PermissionReport> {
  const before = readStatus(id);
  log.info('request', { id, before });

  if (platform === 'darwin' && before === 'missing') {
    try {
      if (id === 'microphone') {
        await systemPreferences.askForMediaAccess('microphone');
      } else if (id === 'accessibility') {
        systemPreferences.isTrustedAccessibilityClient(true);
      } else if (id === 'screen') {
        // A tiny capture request makes macOS list this app under Screen
        // Recording and show its prompt the first time.
        await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
      }
    } catch (err) {
      log.warn('request failed', { id, err: String(err) });
    }
  }

  const after = readStatus(id);
  if (after !== 'granted' && after !== 'not-needed' && (before !== 'missing' || id === 'screen')) {
    await openPermissionSettings(id);
  }
  return getPermissionReport();
}

export async function openPermissionSettings(id: PermissionId): Promise<void> {
  const url = settingsUrlFor(platform, id);
  if (!url) return;
  log.info('open settings', { id, url });
  await shell.openExternal(url);
}
