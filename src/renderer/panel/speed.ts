// The Speed section of the panel: the last 20 questions against spec
// section 10's budget, and the latest speed test report.

import type { SpeedMs, SpeedSummary } from '../../shared/ipc';

const COLUMNS: Array<keyof SpeedMs> = [
  'releaseToFinal',
  'transcriptToFirstToken',
  'sentenceToAudio',
  'releaseToFirstSound',
  'doStep',
];

function grade(ms: number, budget: number): string {
  return ms <= budget ? 'ok' : ms <= budget * 1.5 ? 'near' : 'over';
}

function cell(ms: number | undefined, budget: number): HTMLTableCellElement {
  const td = document.createElement('td');
  if (ms === undefined) {
    td.textContent = '–';
    return td;
  }
  td.textContent = ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms} ms`;
  td.className = grade(ms, budget);
  return td;
}

function textCell(text: string, className?: string): HTMLTableCellElement {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

export function mountSpeed(): void {
  const api = window.buddy;
  const body = document.querySelector('#speed-table tbody') as HTMLTableSectionElement;
  const empty = document.getElementById('speed-empty') as HTMLElement;
  const progress = document.getElementById('speed-progress') as HTMLElement;
  const runBtn = document.getElementById('speed-run-btn') as HTMLButtonElement;
  const report = document.getElementById('speed-report') as HTMLPreElement;
  let lastKey = '';

  const render = (s: SpeedSummary) => {
    const key = `${s.rows.length}:${s.rows[0]?.ts ?? ''}:${s.lastTest?.length ?? 0}`;
    if (key === lastKey) return;
    lastKey = key;
    empty.hidden = s.rows.length > 0;
    const rows: HTMLTableRowElement[] = [];
    if (s.rows.length > 0) {
      const target = document.createElement('tr');
      target.append(textCell('Target', 'target'), textCell('', 'target'));
      for (const k of COLUMNS) target.append(textCell(`${s.budget[k]} ms`, 'target'));
      const med = document.createElement('tr');
      med.className = 'medians';
      med.append(textCell('Median'), textCell(''));
      for (const k of COLUMNS) med.append(cell(s.medians[k], s.budget[k]));
      rows.push(target, med);
    }
    for (const r of s.rows) {
      const tr = document.createElement('tr');
      const time = new Date(r.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      tr.append(textCell(time), textCell(r.outcome === 'ok' ? r.mode : `${r.mode} (${r.outcome})`));
      for (const k of COLUMNS) tr.append(cell(r.ms[k], s.budget[k]));
      rows.push(tr);
    }
    body.replaceChildren(...rows);
    report.hidden = !s.lastTest;
    report.textContent = s.lastTest ?? '';
  };

  const refresh = async () => {
    if (document.hidden) return;
    try {
      render(await api.speed.summary());
    } catch {
      // main not ready yet
    }
  };

  runBtn.addEventListener('click', () => {
    runBtn.disabled = true;
    void api.speed.run().finally(() => {
      runBtn.disabled = false;
      void refresh();
    });
  });
  api.speed.onProgress((text) => {
    progress.textContent = text;
    runBtn.disabled = text !== '' && !text.startsWith('Speed test failed');
    if (!text) void refresh();
  });
  api.speed.onShow(() => {
    void refresh();
    document.getElementById('speed-heading')?.scrollIntoView({ behavior: 'smooth' });
  });
  window.addEventListener('focus', () => void refresh());
  setInterval(() => void refresh(), 3000);
  void refresh();
}
