// One JSON line per interaction in <userData>/logs/timings.jsonl, plus a
// one-line console summary. Speed is the main feature, so measure it.

import { appendFile, mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from './logger';

const log = createLogger('timing');

export interface TimingRecord {
  ts: string;
  turnId: number;
  outcome: 'ok' | 'interrupted' | 'cancelled' | 'empty' | 'error';
  /** guide: answered with a screenshot. chat: voice only. do: took control. */
  mode: 'guide' | 'chat' | 'do';
  stt: string;
  tts: string;
  model: string;
  /** Milliseconds between stages; missing when a stage never happened. */
  ms: Partial<Record<TimingKey, number>>;
  tokens?: { input: number; output: number; cacheRead: number };
  /** The pointer's screen; bytes is for all screens sent, count when more than one. */
  screen?: { width: number; height: number; bytes: number; format: string; captureMs: number; count?: number };
  /** How many points the buddy flew to. */
  points?: number;
  /** Do mode: how the run ended and each Claude step (text only, no screenshots). */
  do?: {
    outcome: string;
    steps: Array<{ llmMs: number; firstTextMs?: number; actionsMs: number; actions: string[]; cacheRead: number }>;
  };
  error?: string;
}

export type TimingKey =
  | 'holdMs'
  | 'pressToScreenshot'
  | 'pressToFirstMicFrame'
  | 'releaseToFinalTranscript'
  | 'transcriptToFirstToken'
  | 'firstTokenToFirstSentence'
  | 'firstSentenceToFirstAudio'
  | 'releaseToFirstSound'
  | 'releaseToDone'
  | 'bargeInToStop';

export interface TimingSink {
  write(record: TimingRecord): void;
}

export class JsonlTimingSink implements TimingSink {
  private readonly file: string;
  private ready: Promise<unknown>;
  private readonly kept: TimingRecord[] = [];

  constructor(
    dir: string,
    private readonly keep = 100,
  ) {
    this.file = join(dir, 'timings.jsonl');
    this.ready = mkdir(dir, { recursive: true })
      .then(() => this.loadTail())
      .catch(() => undefined);
    log.info('timings file', { file: this.file });
  }

  /** The latest records, oldest first (for the panel's speed table). */
  async recent(): Promise<TimingRecord[]> {
    await this.ready;
    return this.kept.slice();
  }

  write(record: TimingRecord): void {
    this.remember(record);
    const m = record.ms;
    log.info(
      `turn ${record.turnId} ${record.mode} ${record.outcome}: release->final ${fmt(m.releaseToFinalTranscript)}, ` +
        `->first token ${fmt(m.transcriptToFirstToken)}, release->first sound ${fmt(m.releaseToFirstSound)}`,
    );
    this.ready = this.ready.then(() =>
      appendFile(this.file, JSON.stringify(record) + '\n').catch(() => undefined),
    );
  }

  private remember(r: TimingRecord): void {
    this.kept.push(r);
    if (this.kept.length > this.keep) this.kept.splice(0, this.kept.length - this.keep);
  }

  /** Earlier sessions' records, so the speed table is not empty after a restart. */
  private async loadTail(): Promise<void> {
    const size = await stat(this.file).then((s) => s.size, () => 0);
    if (size === 0 || size > 5_000_000) return;
    const lines = (await readFile(this.file, 'utf8')).trim().split('\n').slice(-this.keep);
    const earlier: TimingRecord[] = [];
    for (const line of lines) {
      try {
        earlier.push(JSON.parse(line) as TimingRecord);
      } catch {
        // skip a torn line
      }
    }
    this.kept.unshift(...earlier);
    if (this.kept.length > this.keep) this.kept.splice(0, this.kept.length - this.keep);
  }
}

function fmt(v: number | undefined): string {
  return v === undefined ? '-' : `${Math.round(v)}ms`;
}
