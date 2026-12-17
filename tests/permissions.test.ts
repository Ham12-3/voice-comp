import { describe, expect, it } from 'vitest';
import {
  PERMISSION_COPY,
  PERMISSION_ORDER,
  allReady,
  isReady,
  mapMediaStatus,
  settingsUrlFor,
  type PermissionInfo,
  type PermissionStatus,
} from '../src/shared/permissions';

function perm(status: PermissionStatus, id: PermissionInfo['id'] = 'microphone'): PermissionInfo {
  return { id, ...PERMISSION_COPY[id], status, needsRestartAfterGrant: false, canRequest: false };
}

describe('mapMediaStatus', () => {
  it.each([
    ['granted', 'granted'],
    ['denied', 'denied'],
    ['restricted', 'restricted'],
    ['not-determined', 'missing'],
    ['unknown', 'missing'],
    ['something-new', 'missing'],
  ] as const)('%s -> %s', (raw, expected) => {
    expect(mapMediaStatus(raw)).toBe(expected);
  });
});

describe('readiness', () => {
  it('treats granted and not-needed as ready', () => {
    expect(isReady('granted')).toBe(true);
    expect(isReady('not-needed')).toBe(true);
    expect(isReady('missing')).toBe(false);
    expect(isReady('denied')).toBe(false);
    expect(isReady('restricted')).toBe(false);
  });

  it('allReady needs every permission ready', () => {
    expect(allReady([perm('granted'), perm('not-needed', 'screen')])).toBe(true);
    expect(allReady([perm('granted'), perm('denied', 'screen')])).toBe(false);
    expect(allReady([])).toBe(true);
  });
});

describe('settingsUrlFor', () => {
  it('has a macOS deep link for every permission', () => {
    for (const id of PERMISSION_ORDER) {
      expect(settingsUrlFor('darwin', id)).toMatch(/^x-apple\.systempreferences:.*Privacy_/);
    }
  });

  it('only links the microphone on Windows', () => {
    expect(settingsUrlFor('win32', 'microphone')).toBe('ms-settings:privacy-microphone');
    expect(settingsUrlFor('win32', 'screen')).toBeUndefined();
    expect(settingsUrlFor('win32', 'accessibility')).toBeUndefined();
  });

  it('has nothing on other platforms', () => {
    expect(settingsUrlFor('linux', 'microphone')).toBeUndefined();
  });
});
