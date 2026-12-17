// One JSON line per interaction in <userData>/logs/timings.jsonl, plus a
// one-line console summary. Speed is the main feature, so measure it.

import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from './logger';

const log = createLogger('timing');

export interface TimingRecord {
  ts: string;
  turnId: number;
  outcome: 'ok' | 'interrupted' | 'cancelled' | 'empty' | 'error';
  stt: string;
  tts: string;
  model: string;
  /** Milliseconds between stages; missing when a stage never happened. */
  ms: Partial<Record<TimingKey, number>>;
  tokens?: { input: number; output: number; cacheRead: number };
  error?: string;
}

export type TimingKey =
  | 'holdMs'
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

  constructor(dir: string) {
    this.file = join(dir, 'timings.jsonl');
    this.ready = mkdir(dir, { recursive: true }).catch(() => undefined);
    log.info('timings file', { file: this.file });
  }

  write(record: TimingRecord): void {
    const m = record.ms;
    log.info(
      `turn ${record.turnId} ${record.outcome}: release->final ${fmt(m.releaseToFinalTranscript)}, ` +
        `->first token ${fmt(m.transcriptToFirstToken)}, release->first sound ${fmt(m.releaseToFirstSound)}`,
    );
    this.ready = this.ready.then(() =>
      appendFile(this.file, JSON.stringify(record) + '\n').catch(() => undefined),
    );
  }
}

function fmt(v: number | undefined): string {
  return v === undefined ? '-' : `${Math.round(v)}ms`;
}
