// The action log (spec section 11): every Do mode action and safety decision,
// with time and target, as text only (never screenshots). Kept in memory for
// the panel and appended to <userData>/logs/actions.jsonl.

import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ActionLogEntry, ActionLogKind } from '../shared/ipc';
import { createLogger } from './logger';

const log = createLogger('action');

export class ActionLog {
  readonly file: string;
  private readonly entries: ActionLogEntry[] = [];
  private ready: Promise<unknown>;
  private task = 0;

  constructor(
    dir: string,
    private readonly keep = 500,
  ) {
    this.file = join(dir, 'actions.jsonl');
    this.ready = mkdir(dir, { recursive: true }).catch(() => undefined);
  }

  /** Call when a new task starts; later entries carry its number. */
  newTask(request: string): void {
    this.task++;
    this.add('task', request);
  }

  add(kind: ActionLogKind, text: string): void {
    const entry: ActionLogEntry = { ts: new Date().toISOString(), task: this.task, kind, text: text.slice(0, 300) };
    this.entries.push(entry);
    if (this.entries.length > this.keep) this.entries.shift();
    log.info(`#${entry.task} ${kind}: ${entry.text}`);
    this.ready = this.ready.then(() =>
      appendFile(this.file, `${JSON.stringify(entry)}\n`).catch((err: unknown) =>
        log.warn('could not write the action log', { err: String(err) }),
      ),
    );
  }

  /** Newest first. */
  recent(n = 100): ActionLogEntry[] {
    return this.entries.slice(-n).reverse();
  }
}
