// The History section: what you asked and what the buddy said, newest first.
// Kept in memory only, never written to disk (spec section 11: privacy), and
// cleared when you press Clear or quit.

import type { HistoryEntry } from '../shared/ipc';

export class ConversationLog {
  private readonly entries: HistoryEntry[] = [];

  constructor(private readonly keep = 100) {}

  add(e: HistoryEntry): void {
    if (!e.user.trim()) return;
    this.entries.push({ ...e, user: e.user.slice(0, 2000), reply: e.reply.slice(0, 4000) });
    if (this.entries.length > this.keep) this.entries.shift();
  }

  /** Newest first. */
  list(): HistoryEntry[] {
    return this.entries.slice().reverse();
  }

  clear(): void {
    this.entries.length = 0;
  }
}
