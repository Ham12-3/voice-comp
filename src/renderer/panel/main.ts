// Permissions screen. Re-checks when the window gets focus and every 2 s, so
// it updates as soon as you flip a switch in System Settings.

import type { PermissionId, PermissionInfo, PermissionReport } from '../../shared/permissions';
import { mountActionLog } from './actionLog';
import { mountKeys } from './keys';
import { mountHistory, mountLocalModels, mountSectionLinks, mountSettings } from './settings';
import { mountSpeed } from './speed';
import { STATUS_LABEL, actionFor, summaryText } from './view';

const list = document.getElementById('perm-list') as HTMLUListElement;
const summary = document.getElementById('summary') as HTMLSpanElement;
const recheckBtn = document.getElementById('recheck-btn') as HTMLButtonElement;
const restartNote = document.getElementById('restart-note') as HTMLElement;
const restartBtn = document.getElementById('restart-btn') as HTMLButtonElement;
const devNote = document.getElementById('dev-note') as HTMLParagraphElement;

const api = window.buddy;
/** Permissions the user went to fix that need a restart to show as granted. */
const touchedNeedingRestart = new Set<PermissionId>();

devNote.hidden = !(location.protocol.startsWith('http') && api.platform === 'darwin');

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderRow(p: PermissionInfo): HTMLLIElement {
  const li = el('li');
  li.dataset['id'] = p.id;

  const name = el('div', 'name', p.label);
  name.append(el('span', `badge ${p.status}`, STATUS_LABEL[p.status]));
  li.append(name);

  const actions = el('div', 'actions');
  const action = actionFor(p);
  if (action !== 'none') {
    const btn = el('button', undefined, action === 'allow' ? 'Allow' : 'Open Settings');
    btn.type = 'button';
    btn.addEventListener('click', () => void onAction(p, btn));
    actions.append(btn);
  }
  li.append(actions);
  li.append(el('div', 'why', p.why));
  return li;
}

async function onAction(p: PermissionInfo, btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  try {
    if (p.needsRestartAfterGrant) touchedNeedingRestart.add(p.id);
    const report =
      actionFor(p) === 'allow' ? await api.permissions.request(p.id) : await openSettings(p.id);
    render(report);
  } finally {
    btn.disabled = false;
  }
}

async function openSettings(id: PermissionId): Promise<PermissionReport> {
  await api.permissions.openSettings(id);
  return api.permissions.get();
}

function render(report: PermissionReport): void {
  list.replaceChildren(...report.permissions.map(renderRow));
  summary.textContent = summaryText(report);
  summary.classList.toggle('ok', report.allGranted);
  const needsRestart = report.permissions.some(
    (p) => touchedNeedingRestart.has(p.id) && p.status !== 'granted',
  );
  restartNote.hidden = !needsRestart;
}

async function refresh(): Promise<void> {
  render(await api.permissions.get());
}

recheckBtn.addEventListener('click', () => void refresh());
restartBtn.addEventListener('click', () => void api.app.relaunch());
window.addEventListener('focus', () => void refresh());
setInterval(() => {
  if (document.visibilityState === 'visible') void refresh();
}, 2000);

void refresh();

// ---------- push-to-talk test ----------

const hotkeyBadge = document.getElementById('hotkey-badge') as HTMLSpanElement;
const hotkeyHelp = document.getElementById('hotkey-help') as HTMLDivElement;
let hotkeySeen = false;

api.hotkey.onState((s) => {
  if (s === 'not-running') {
    hotkeyBadge.className = 'badge missing';
    hotkeyBadge.textContent = 'Waiting';
    hotkeyHelp.textContent = 'Needs Accessibility (above). It starts by itself once granted.';
    return;
  }
  hotkeyHelp.textContent = 'Release to send. Press Escape twice to stop it.';
  if (s === 'pressed') {
    hotkeySeen = true;
    hotkeyBadge.className = 'badge pressed';
    hotkeyBadge.textContent = 'Pressed';
  } else {
    hotkeyBadge.className = hotkeySeen ? 'badge granted' : 'badge missing';
    hotkeyBadge.textContent = hotkeySeen ? 'Working' : 'Not tested';
  }
});

// ---------- API keys ----------

void mountKeys(document.getElementById('key-list') as HTMLUListElement);

// ---------- settings and history ----------

mountSettings();
mountLocalModels();
mountHistory();
mountSectionLinks();

// ---------- speed ----------

mountSpeed();

// ---------- action log ----------

mountActionLog(
  document.getElementById('log-list') as HTMLOListElement,
  document.getElementById('log-empty') as HTMLElement,
  document.getElementById('log-file-btn') as HTMLButtonElement,
);
