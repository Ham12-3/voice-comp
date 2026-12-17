// Pure numbers for the speed pass: medians, the spec's latency budget
// (section 10), the panel's last-20 table and the speed test's estimate.

import type { SpeedMs, SpeedRow, SpeedSummary } from '../../shared/ipc';
import type { TimingRecord } from '../timings';

/** Spec section 10, in ms. */
export const BUDGET: Required<SpeedMs> = {
  releaseToFinal: 300,
  transcriptToFirstToken: 700,
  sentenceToAudio: 250,
  releaseToFirstSound: 1300,
  doStep: 2500,
};

export const BUDGET_LABEL: Record<keyof SpeedMs, string> = {
  releaseToFinal: 'Key release to final transcript',
  transcriptToFirstToken: 'Transcript to first Claude token',
  sentenceToAudio: 'First sentence to first audio',
  releaseToFirstSound: 'Key release to first sound',
  doStep: 'One Do mode step',
};

export function median(xs: readonly number[]): number | undefined {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** One table row per interaction. */
export function rowFor(r: TimingRecord): SpeedRow {
  const ms: SpeedMs = {};
  const set = (k: keyof SpeedMs, v: number | undefined) => {
    if (v !== undefined && Number.isFinite(v)) ms[k] = Math.round(v);
  };
  set('releaseToFinal', r.ms.releaseToFinalTranscript);
  set('transcriptToFirstToken', r.ms.transcriptToFirstToken);
  set('sentenceToAudio', r.ms.firstSentenceToFirstAudio);
  set('releaseToFirstSound', r.ms.releaseToFirstSound);
  const steps = r.do?.steps ?? [];
  set('doStep', median(steps.filter((s) => s.actions.length > 0).map((s) => s.llmMs + s.actionsMs)));
  return { ts: r.ts, mode: r.mode, outcome: r.outcome, ms };
}

/** The panel's table: newest first, plus the median of each column. */
export function summarize(records: readonly TimingRecord[], n = 20): SpeedSummary {
  const rows = records
    .filter((r) => r.outcome !== 'empty' && r.outcome !== 'cancelled')
    .slice(-n)
    .map(rowFor)
    .reverse();
  const medians: SpeedMs = {};
  for (const k of Object.keys(BUDGET) as Array<keyof SpeedMs>) {
    const m = median(rows.flatMap((row) => (row.ms[k] === undefined ? [] : [row.ms[k]!])));
    if (m !== undefined) medians[k] = Math.round(m);
  }
  return { rows, medians, budget: BUDGET };
}

/** green under budget, amber up to 1.5x, red beyond. */
export function grade(ms: number, budget: number): 'ok' | 'near' | 'over' {
  return ms <= budget ? 'ok' : ms <= budget * 1.5 ? 'near' : 'over';
}

export interface StageEstimate {
  key: keyof SpeedMs;
  ms: number;
  /** Where the number came from, in a few words. */
  from: string;
}

/**
 * Adds measured stages into key release -> first sound, the way a real turn
 * runs them one after another, and lists the stages that are over budget.
 */
export function estimate(stages: StageEstimate[]): { total?: StageEstimate; blockers: string[] } {
  const get = (k: keyof SpeedMs) => stages.find((s) => s.key === k);
  const parts = [get('releaseToFinal'), get('transcriptToFirstToken'), get('sentenceToAudio')];
  const total = parts.every(Boolean)
    ? { key: 'releaseToFirstSound' as const, ms: Math.round(parts.reduce((a, s) => a + s!.ms, 0)), from: 'sum of the stages above' }
    : undefined;
  const all = total ? [...stages, total] : stages;
  const blockers = all
    .filter((s) => s.ms > BUDGET[s.key])
    .sort((a, b) => b.ms - BUDGET[b.key] - (a.ms - BUDGET[a.key]))
    .map((s) => `${BUDGET_LABEL[s.key]}: ${s.ms} ms, budget ${BUDGET[s.key]} ms (${s.from})`);
  return { ...(total ? { total } : {}), blockers };
}
