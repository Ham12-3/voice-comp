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
  /** guide: answered with a screenshot. chat: voice only. do: took control. */
  mode: 'guide' | 'chat' | 'do';
  stt: string;
  tts: string;
  model: string;
  /** Milliseconds between stages; missing when a stage never happened. */
  ms: Partial<Record<TimingKey, number>>;
  tokens?: { input: number; output: number; cacheRead: number };
  screen?: { width: number; height: number; bytes: number; format: string; captureMs: number };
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

  constructor(dir: string) {
    this.file = join(dir, 'timings.jsonl');
    this.ready = mkdir(dir, { recursive: true }).catch(() => undefined);
    log.info('timings file', { file: this.file });
  }

  write(record: TimingRecord): void {
    const m = record.ms;
    log.info(
      `turn ${record.turnId} ${record.mode} ${record.outcome}: release->final ${fmt(m.releaseToFinalTranscript)}, ` +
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
