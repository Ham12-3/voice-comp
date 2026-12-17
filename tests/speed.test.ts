import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { thinkingParam } from '../src/main/agent/claudeClient';
import { BUDGET, estimate, grade, median, rowFor, summarize } from '../src/main/speed/stats';
import { JsonlTimingSink, type TimingRecord } from '../src/main/timings';

const rec = (over: Partial<TimingRecord> & { ms?: TimingRecord['ms'] } = {}): TimingRecord => ({
  ts: '2026-12-17T10:00:00.000Z',
  turnId: 1,
  outcome: 'ok',
  mode: 'guide',
  stt: 'deepgram-flux',
  tts: 'elevenlabs',
  model: 'claude-haiku-5-5',
  ms: {},
  ...over,
});

describe('speed stats', () => {
  it('takes medians', () => {
    expect(median([])).toBeUndefined();
    expect(median([5])).toBe(5);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('maps a timing record to the panel columns', () => {
    const row = rowFor(
      rec({
        mode: 'do',
        ms: { releaseToFinalTranscript: 210.4, transcriptToFirstToken: 650, firstSentenceToFirstAudio: 180, releaseToFirstSound: 1180 },
        do: {
          outcome: 'done',
          steps: [
            { llmMs: 1500, actionsMs: 600, actions: ['click'], cacheRead: 0 },
            { llmMs: 1800, actionsMs: 500, actions: ['type'], cacheRead: 100 },
            { llmMs: 900, actionsMs: 0, actions: [], cacheRead: 100 }, // final "done" turn
          ],
        },
      }),
    );
    expect(row.ms).toEqual({ releaseToFinal: 210, transcriptToFirstToken: 650, sentenceToAudio: 180, releaseToFirstSound: 1180, doStep: 2200 });
  });

  it('summarizes the last 20 newest first, skipping empty presses', () => {
    const records = Array.from({ length: 25 }, (_, i) => rec({ turnId: i, ts: `t${i}`, ms: { releaseToFirstSound: 1000 + i } }));
    records.push(rec({ outcome: 'empty', ts: 'empty' }));
    const s = summarize(records);
    expect(s.rows).toHaveLength(20);
    expect(s.rows[0]!.ts).toBe('t24');
    expect(s.medians.releaseToFirstSound).toBe(Math.round((1014 + 1015) / 2));
    expect(s.budget).toEqual(BUDGET);
  });

  it('grades against the budget', () => {
    expect(grade(250, 300)).toBe('ok');
    expect(grade(400, 300)).toBe('near');
    expect(grade(451, 300)).toBe('over');
  });

  it('adds the stages into key release to first sound and names the blockers', () => {
    const { total, blockers } = estimate([
      { key: 'releaseToFinal', ms: 250, from: 'test' },
      { key: 'transcriptToFirstToken', ms: 900, from: 'Haiku' },
      { key: 'sentenceToAudio', ms: 200, from: 'ElevenLabs' },
      { key: 'doStep', ms: 2300, from: 'Sonnet' },
    ]);
    expect(total?.ms).toBe(1350);
    expect(blockers).toHaveLength(2);
    expect(blockers[0]).toMatch(/^Transcript to first Claude token: 900 ms, budget 700/);
    expect(blockers[1]).toMatch(/^Key release to first sound: 1350 ms/);
    expect(estimate([{ key: 'releaseToFinal', ms: 100, from: 'x' }]).total).toBeUndefined();
  });
});

describe('Guide thinking setting', () => {
  it('turns thinking off the way each model accepts', () => {
    expect(thinkingParam('claude-haiku-5-5', 'off')).toEqual({ type: 'disabled' });
    expect(thinkingParam('claude-sonnet-5-5', 'off')).toEqual({ type: 'between_tools' });
    expect(thinkingParam('claude-opus-5-5', 'off')).toBeUndefined();
    expect(thinkingParam('claude-haiku-5-5', 'adaptive')).toEqual({ type: 'adaptive' });
  });
});

describe('JsonlTimingSink', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('keeps records in memory and loads earlier ones from the file', async () => {
    dir = await mkdtemp(join(tmpdir(), 'timings-'));
    await writeFile(join(dir, 'timings.jsonl'), `${JSON.stringify(rec({ ts: 'old' }))}\n{torn\n`);
    const sink = new JsonlTimingSink(dir, 3);
    sink.write(rec({ ts: 'a' }));
    sink.write(rec({ ts: 'b' }));
    sink.write(rec({ ts: 'c' }));
    const kept = await sink.recent();
    expect(kept.map((r) => r.ts)).toEqual(['a', 'b', 'c']);
    const roomy = new JsonlTimingSink(dir, 10);
    roomy.write(rec({ ts: 'd' }));
    expect((await roomy.recent()).map((r) => r.ts)).toEqual(['old', 'a', 'b', 'c', 'd']);
  });
});
