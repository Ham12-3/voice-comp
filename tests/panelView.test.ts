import { describe, expect, it } from 'vitest';
import { PERMISSION_COPY, type PermissionInfo, type PermissionReport } from '../src/shared/permissions';
import { actionFor, summaryText } from '../src/renderer/panel/view';

function perm(over: Partial<PermissionInfo> = {}): PermissionInfo {
  return {
    id: 'microphone',
    ...PERMISSION_COPY.microphone,
    status: 'missing',
    needsRestartAfterGrant: false,
    canRequest: false,
    ...over,
  };
}

function report(perms: PermissionInfo[], allGranted: boolean): PermissionReport {
  return { platform: 'darwin', permissions: perms, allGranted, checkedAt: 0 };
}

describe('actionFor', () => {
  it('shows nothing when ready', () => {
    expect(actionFor(perm({ status: 'granted' }))).toBe('none');
    expect(actionFor(perm({ status: 'not-needed' }))).toBe('none');
  });

  it('offers the OS prompt when the app can ask', () => {
    expect(actionFor(perm({ status: 'missing', canRequest: true }))).toBe('allow');
  });

  it('sends you to Settings when the app cannot ask', () => {
    expect(actionFor(perm({ status: 'denied' }))).toBe('open-settings');
    expect(actionFor(perm({ status: 'restricted' }))).toBe('open-settings');
    expect(actionFor(perm({ status: 'missing', canRequest: false }))).toBe('open-settings');
  });
});

describe('summaryText', () => {
  it('says all set when everything is granted', () => {
    expect(summaryText(report([perm({ status: 'granted' })], true))).toMatch(/All set/);
  });

  it('counts what is still needed', () => {
    const r = report(
      [
        perm({ status: 'granted' }),
        perm({ id: 'screen', status: 'denied' }),
        perm({ id: 'accessibility', status: 'missing' }),
      ],
      false,
    );
    expect(summaryText(r)).toBe('2 of 3 still needed');
  });
});
