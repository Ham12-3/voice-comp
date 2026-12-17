// Pure view logic for the permissions screen (unit tested).

import type { PermissionInfo, PermissionReport, PermissionStatus } from '../../shared/permissions';

export type RowAction = 'allow' | 'open-settings' | 'none';

export function actionFor(p: PermissionInfo): RowAction {
  if (p.status === 'granted' || p.status === 'not-needed') return 'none';
  if (p.canRequest) return 'allow';
  return 'open-settings';
}

export const STATUS_LABEL: Record<PermissionStatus, string> = {
  granted: 'Granted',
  missing: 'Missing',
  denied: 'Denied',
  restricted: 'Blocked',
  'not-needed': 'Not needed',
};

export function summaryText(report: PermissionReport): string {
  if (report.allGranted) return 'All set. You can close this window.';
  const missing = report.permissions.filter(
    (p) => p.status !== 'granted' && p.status !== 'not-needed',
  ).length;
  return `${missing} of ${report.permissions.length} still needed`;
}
