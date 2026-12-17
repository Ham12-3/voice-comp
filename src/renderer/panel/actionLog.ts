// The action log section of the panel: newest first, refreshed every 2 s
// while the panel is open.

import type { ActionLogEntry } from '../../shared/ipc';

export function mountActionLog(list: HTMLOListElement, empty: HTMLElement, fileBtn: HTMLButtonElement): void {
  const api = window.buddy;
  let lastKey = '';

  const render = (entries: ActionLogEntry[]) => {
    const key = entries.length ? `${entries.length}:${entries[0]!.ts}` : '0';
    if (key === lastKey) return;
    lastKey = key;
    empty.hidden = entries.length > 0;
    list.replaceChildren(
      ...entries.map((e) => {
        const li = document.createElement('li');
        li.className = `k-${e.kind}`;
        const time = document.createElement('span');
        time.className = 'time';
        time.textContent = new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const kind = document.createElement('span');
        kind.className = 'kind';
        kind.textContent = e.kind;
        const text = document.createElement('span');
        text.className = 'text';
        text.textContent = `#${e.task} ${e.text}`;
        li.append(time, kind, text);
        return li;
      }),
    );
  };

  const refresh = async () => {
    if (document.hidden) return;
    try {
      render(await api.actions.list());
    } catch {
      // Main not ready yet.
    }
  };

  fileBtn.addEventListener('click', () => void api.actions.openFile());
  api.actions.onShow(() => {
    void refresh();
    document.getElementById('log-heading')?.scrollIntoView({ behavior: 'smooth' });
  });
  window.addEventListener('focus', () => void refresh());
  setInterval(() => void refresh(), 2000);
  void refresh();
}
