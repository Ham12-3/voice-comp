// The M5 speed test (tray > Developer, or the Speed section of the panel).
// Measures each stage of the pipeline on its own with your keys, compares
// PNG with JPEG and Haiku with Sonnet, and adds the stages up against the
// spec's latency budget (section 10).
//
// It costs a little: about 24 small Claude calls (9 on Sonnet), a few
// seconds of Deepgram audio and a few hundred ElevenLabs characters. Test
// audio is made with the built-in voice; nothing of yours is recorded or sent.

import type Anthropic from '@anthropic-ai/sdk';
import { app } from 'electron';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { thinkingParam, type ClaudeClient, type GuideThinking, type ImageInput } from '../agent/claudeClient';
import { PointTagParser } from '../agent/pointTags';
import { DO_PROMPT, GUIDE_PROMPT, guideUserText } from '../agent/prompts';
import { config } from '../config';
import { createLogger } from '../logger';
import { renderCalibrationPage } from '../screen/calibration';
import { buildCalibrationPage, questionFor, type CalibrationTarget } from '../screen/calibrationPage';
import { SentenceChunker } from '../voice/sentenceChunker';
import type { SttClient } from '../voice/stt/types';
import { renderSpeech } from '../voice/tts/system';
import { parseWav } from '../voice/tts/wav';
import type { ElevenLabsTts } from '../voice/tts/elevenlabs';
import type { TtsClient } from '../voice/tts/types';
import { BUDGET, BUDGET_LABEL, estimate, median, type StageEstimate } from './stats';

const SYSTEM_VOICE = process.platform === 'win32' ? 'Windows voice' : 'macOS voice';

const log = createLogger('speed-test');
const WIDTH = 1280;
const HEIGHT = 800;
const REPS = 3;
const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';

export interface SpeedTestDeps {
  claude: ClaudeClient;
  /** Undefined when there is no key for it. */
  stt?: SttClient;
  elevenlabs?: ElevenLabsTts;
  systemTts?: TtsClient;
  /** Free on-device models, when downloaded. */
  parakeet?: SttClient;
  kokoro?: TtsClient;
  /** What the app uses right now, so the estimate adds up the right stages. */
  active?: { stt: string; voice: string };
  progress(text: string): void;
}

export interface SpeedLine {
  group: 'network' | 'screen' | 'speech-to-text' | 'guide' | 'do' | 'voice';
  label: string;
  /** Median over the runs. */
  ms?: number;
  runs: number[];
  detail?: string;
  skipped?: string;
}

export interface SpeedReport {
  ts: string;
  lines: SpeedLine[];
  stages: StageEstimate[];
  total?: StageEstimate;
  blockers: string[];
  text: string;
}

export async function runSpeedTest(d: SpeedTestDeps): Promise<SpeedReport> {
  const lines: SpeedLine[] = [];
  const add = (l: SpeedLine) => {
    lines.push(l);
    log.info(`${l.group} ${l.label}: ${l.skipped ? `skipped (${l.skipped})` : `${l.ms ?? '-'} ms ${l.detail ?? ''}`}`);
  };

  d.progress('Checking network connections…');
  for (const host of ['api.anthropic.com', 'api.deepgram.com', 'api.elevenlabs.io']) {
    add(await timeRuns('network', `New secure connection to ${host}`, REPS, () => tlsConnect(host)));
  }

  d.progress('Rendering the test screen…');
  const seed = Date.now() % 1_000_000;
  const { html, targets } = buildCalibrationPage(seed);
  const { image, truth } = await renderCalibrationPage(html, targets);
  const png = { data: image.toPNG(), mediaType: 'image/png' } as const;
  const jpeg = { data: image.toJPEG(config.screen.jpegQuality), mediaType: 'image/jpeg' } as const;
  add(encodeLine('PNG', () => image.toPNG().length));
  add(encodeLine(`JPEG quality ${config.screen.jpegQuality}`, () => image.toJPEG(config.screen.jpegQuality).length));
  const picks = targets.slice(0, REPS);

  // ---------- speech to text ----------
  if (!d.stt) add({ group: 'speech-to-text', label: 'Deepgram Flux', runs: [], skipped: 'no Deepgram key' });
  else if (process.platform !== 'darwin' && process.platform !== 'win32') {
    add({ group: 'speech-to-text', label: 'Deepgram Flux', runs: [], skipped: 'test audio needs macOS or Windows' });
  }
  else {
    d.progress('Speech to text: streaming a test sentence to Deepgram…');
    add(await sttLine(d.stt, 'Deepgram Flux'));
  }
  if (d.parakeet && (process.platform === 'darwin' || process.platform === 'win32')) {
    d.progress('Speech to text: Parakeet on this computer…');
    add(await sttLine(d.parakeet, 'Parakeet (on this computer)'));
  } else if (!d.parakeet) {
    add({ group: 'speech-to-text', label: 'Parakeet (on this computer)', runs: [], skipped: 'free models not downloaded' });
  }

  // ---------- Guide mode: Claude ----------
  const guideCells: Array<{ label: string; model: string; image: ImageInput; thinking: GuideThinking }> = [
    { label: 'Haiku, PNG, thinking on (M4)', model: HAIKU, image: png, thinking: 'adaptive' },
    { label: 'Haiku, PNG, thinking off', model: HAIKU, image: png, thinking: 'off' },
    { label: 'Haiku, JPEG, thinking off', model: HAIKU, image: jpeg, thinking: 'off' },
    { label: 'Sonnet, JPEG, thinking off', model: SONNET, image: jpeg, thinking: 'off' },
  ];
  for (const cell of guideCells) {
    d.progress(`Guide mode: ${cell.label}…`);
    add(await guideLine(d.claude, cell, picks, truth));
  }

  // ---------- Do mode: one step ----------
  const doCells = [
    { label: 'Sonnet, PNG', model: SONNET, image: png },
    { label: 'Sonnet, JPEG', model: SONNET, image: jpeg },
    { label: 'Haiku (fast), JPEG', model: HAIKU, image: jpeg },
  ];
  for (const cell of doCells) {
    d.progress(`Do mode step: ${cell.label}…`);
    add(await doLine(d.claude, cell, picks, truth));
  }

  // ---------- voice ----------
  const sentence = 'Twelve times nine is one hundred and eight.';
  if (d.elevenlabs) {
    d.progress('Voice: ElevenLabs…');
    add(await timeRuns('voice', 'ElevenLabs, new connection', REPS, () => firstAudio(d.elevenlabs!, sentence)));
    add(
      await timeRuns('voice', 'ElevenLabs, connection opened on key-down', REPS, async () => {
        d.elevenlabs!.prepare();
        await sleep(1500); // you are still talking
        return firstAudio(d.elevenlabs!, sentence);
      }),
    );
  } else add({ group: 'voice', label: 'ElevenLabs', runs: [], skipped: 'no ElevenLabs key' });
  if (d.kokoro) {
    d.progress('Voice: Kokoro on this computer…');
    d.kokoro.prepare?.();
    add(await timeRuns('voice', 'Kokoro (on this computer)', REPS, () => firstAudio(d.kokoro!, sentence)));
    add(
      await timeRuns('voice', 'Kokoro, long first sentence split at its comma', REPS, () =>
        firstAudio(d.kokoro!, 'Sure, open System Settings and click Wallpaper in the sidebar on the left.'),
      ),
    );
  } else {
    add({ group: 'voice', label: 'Kokoro (on this computer)', runs: [], skipped: 'free models not downloaded' });
  }
  if (d.systemTts && (process.platform === 'darwin' || process.platform === 'win32')) {
    add(await timeRuns('voice', `${SYSTEM_VOICE} (offline fallback)`, 2, () => firstAudio(d.systemTts!, sentence)));
  }

  // ---------- add it up ----------
  const stages = stagesFrom(lines, d.active ?? { stt: d.parakeet ? 'parakeet' : 'deepgram', voice: d.kokoro ? 'kokoro' : d.elevenlabs ? 'elevenlabs' : 'system' });
  const { total, blockers } = estimate(stages);
  const report: SpeedReport = {
    ts: new Date().toISOString(),
    lines,
    stages,
    ...(total ? { total } : {}),
    blockers,
    text: '',
  };
  report.text = describe(report);
  await save(report);
  return report;
}

// ---------- the stages ----------

async function sttLine(stt: SttClient, name: string): Promise<SpeedLine> {
  const dir = await mkdtemp(join(tmpdir(), 'voice-buddy-speed-'));
  try {
    const wav = join(dir, 'q.wav');
    // Always the default voice, so results compare between runs.
    const made = await renderSpeech('What is twelve times nine?', wav, { sampleRate: 16000, voice: '' }, new AbortController().signal);
    if (!made) throw new Error('could not make test audio');
    const { pcm, sampleRate } = parseWav(made);
    if (sampleRate !== 16000) throw new Error(`test audio is ${sampleRate} Hz`);
    // Half a second of silence after speech, like letting go of the key.
    const audio = Buffer.concat([pcm, Buffer.alloc(16000)]);
    const runs: number[] = [];
    let heard = '';
    for (let i = 0; i < REPS; i++) {
      const errors: Error[] = [];
      const session = stt.start({ onPartial: () => undefined, onError: (e) => errors.push(e) });
      const frame = 2560; // 80 ms, as Deepgram recommends
      for (let o = 0; o < audio.length; o += frame) {
        session.pushAudio(audio.subarray(o, o + frame));
        await sleep(80); // real time, like a microphone
      }
      const t0 = performance.now();
      heard = await session.finish();
      if (errors[0]) throw errors[0];
      runs.push(performance.now() - t0);
    }
    return line('speech-to-text', `${name}: key release to final transcript`, runs, `heard "${heard}"`);
  } catch (err) {
    return { group: 'speech-to-text', label: name, runs: [], skipped: errText(err) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function guideLine(
  claude: ClaudeClient,
  cell: { label: string; model: string; image: ImageInput; thinking: GuideThinking },
  picks: CalibrationTarget[],
  truth: Map<string, { x: number; y: number }>,
): Promise<SpeedLine> {
  const first: number[] = [];
  const sentence: number[] = [];
  const errors: number[] = [];
  let missed = 0;
  try {
    for (const target of picks) {
      const t0 = performance.now();
      let firstAt: number | undefined;
      let sentenceAt: number | undefined;
      let text = '';
      const chunker = new SentenceChunker(config.chunker.maxWords);
      await claude.stream({
        system: GUIDE_PROMPT,
        history: [],
        user: guideUserText({ width: WIDTH, height: HEIGHT }, questionFor(target)),
        image: cell.image,
        model: cell.model,
        thinking: cell.thinking,
        signal: AbortSignal.timeout(30_000),
        onText: (delta) => {
          firstAt ??= performance.now();
          text += delta;
          if (sentenceAt === undefined && chunker.push(delta).length > 0) sentenceAt = performance.now();
        },
      });
      sentenceAt ??= performance.now();
      if (firstAt !== undefined) first.push(firstAt - t0);
      sentence.push(sentenceAt - t0);
      const parser = new PointTagParser();
      const point = [...parser.push(text), ...parser.flush()].find((s) => s.type === 'point');
      const t = truth.get(target.label)!;
      if (point?.type === 'point') errors.push(Math.hypot(point.x - t.x, point.y - t.y));
      else missed++;
    }
  } catch (err) {
    return { group: 'guide', label: cell.label, runs: [], skipped: errText(err) };
  }
  return line(
    'guide',
    `${cell.label}: transcript to first token`,
    first,
    `first sentence ${fmt(median(sentence))}, pointing error ${pointing(errors, missed)}, ${Math.round(cell.image.data.length / 1024)} KB`,
  );
}

async function doLine(
  claude: ClaudeClient,
  cell: { label: string; model: string; image: ImageInput },
  picks: CalibrationTarget[],
  truth: Map<string, { x: number; y: number }>,
): Promise<SpeedLine> {
  const runs: number[] = [];
  const errors: number[] = [];
  let missed = 0;
  let cacheRead = 0;
  try {
    for (const target of picks) {
      const messages: Anthropic.MessageParam[] = [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: cell.image.mediaType, data: cell.image.data.toString('base64') } },
            {
              type: 'text',
              text: `This is the screen, ${WIDTH}x${HEIGHT} pixels. Click the "${target.label}" control once and nothing else. Do not take a screenshot first.`,
            },
          ],
        },
      ];
      const t0 = performance.now();
      const thinking = thinkingParam(cell.model, 'off');
      const res = await claude.agentStep({
        model: cell.model,
        effort: config.do.effort,
        thinking: thinking?.type === 'between_tools' ? 'between_tools' : 'disabled',
        maxTokens: 1024,
        system: DO_PROMPT,
        messages,
        signal: AbortSignal.timeout(45_000),
        onText: () => undefined,
      });
      runs.push(performance.now() - t0);
      cacheRead += res.cacheReadTokens;
      const click = res.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name.endsWith('click'));
      const c = (click?.input as { coordinate?: [number, number] } | undefined)?.coordinate;
      const t = truth.get(target.label)!;
      if (c) errors.push(Math.hypot(c[0] - t.x, c[1] - t.y));
      else missed++;
    }
  } catch (err) {
    return { group: 'do', label: cell.label, runs: [], skipped: errText(err) };
  }
  return line(
    'do',
    `${cell.label}: Claude's part of one step`,
    runs,
    `click error ${pointing(errors, missed)}${cacheRead ? ', cache hit' : ''}`,
  );
}

/** Time from handing the sentence over to its first audio chunk. */
async function firstAudio(tts: TtsClient, sentence: string): Promise<number> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15_000);
  const t0 = performance.now();
  let first: number | undefined;
  try {
    await tts.speak(
      (async function* () {
        yield sentence;
      })(),
      {
        signal: abort.signal,
        onAudio: () => {
          if (first === undefined) {
            first = performance.now();
            abort.abort(); // the rest of the audio is not needed
          }
        },
      },
    );
  } catch (err) {
    if (first === undefined) throw err;
  } finally {
    clearTimeout(timer);
  }
  if (first === undefined) throw new Error('no audio');
  return first - t0;
}

function tlsConnect(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const socket = connect({ host, port: 443, servername: host, timeout: 5000 }, () => {
      resolve(performance.now() - t0);
      socket.destroy();
    });
    socket.on('error', reject);
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error('timed out'));
    });
  });
}

function encodeLine(label: string, encode: () => number): SpeedLine {
  // Re-render from the same pixels each time so nothing is cached.
  const runs: number[] = [];
  let bytes = 0;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    bytes = encode();
    runs.push(performance.now() - t0);
  }
  return line('screen', `Encode ${label} (${WIDTH}x${HEIGHT})`, runs, `${Math.round(bytes / 1024)} KB, ${uploadNote(bytes)}`);
}

/** What the extra bytes cost to upload on a 10 Mbit/s home connection. */
function uploadNote(bytes: number): string {
  return `about ${Math.round((bytes * 8) / 10_000)} ms to upload at 10 Mbit/s`;
}

// ---------- adding up ----------

export function stagesFrom(lines: SpeedLine[], active: { stt: string; voice: string }): StageEstimate[] {
  const pick = (group: SpeedLine['group'], startsWith: string) =>
    lines.find((l) => l.group === group && l.label.startsWith(startsWith) && l.ms !== undefined);
  const out: StageEstimate[] = [];
  const stt = active.stt === 'parakeet' ? pick('speech-to-text', 'Parakeet') : pick('speech-to-text', 'Deepgram');
  if (stt) out.push({ key: 'releaseToFinal', ms: stt.ms!, from: `${stt.label.split(':')[0]} test` });
  const guide = pick('guide', 'Haiku, JPEG, thinking off') ?? pick('guide', 'Haiku, PNG, thinking off');
  if (guide) out.push({ key: 'transcriptToFirstToken', ms: guide.ms!, from: guide.label.split(':')[0]! });
  const voice =
    active.voice === 'kokoro'
      ? pick('voice', 'Kokoro (on')
      : active.voice === 'elevenlabs'
        ? pick('voice', 'ElevenLabs, connection opened')
        : pick('voice', SYSTEM_VOICE);
  if (voice) out.push({ key: 'sentenceToAudio', ms: voice.ms!, from: voice.label });
  const step = pick('do', 'Sonnet, JPEG') ?? pick('do', 'Sonnet, PNG');
  if (step) {
    // Claude, plus the mouse glide, settle time and next screenshot.
    const rest = config.input.glideMs + config.do.settleMs + 80;
    out.push({ key: 'doStep', ms: Math.round(step.ms! + rest), from: `${step.label.split(':')[0]} + ${rest} ms glide, settle and screenshot` });
  }
  return out;
}

export function describe(r: SpeedReport): string {
  const groups: Array<[SpeedLine['group'], string]> = [
    ['network', 'Network'],
    ['screen', 'Screenshot'],
    ['speech-to-text', 'Speech to text'],
    ['guide', 'Guide mode (Claude)'],
    ['do', 'Do mode (Claude)'],
    ['voice', 'Voice: sentence to first audio'],
  ];
  const out: string[] = [];
  for (const [g, title] of groups) {
    const ls = r.lines.filter((l) => l.group === g);
    if (!ls.length) continue;
    out.push(title);
    for (const l of ls) {
      out.push(l.skipped ? `  ${l.label}: skipped, ${l.skipped}` : `  ${l.label}: ${fmt(l.ms)}${l.detail ? ` (${l.detail})` : ''}`);
    }
    out.push('');
  }
  out.push('Against the budget');
  for (const s of [...r.stages, ...(r.total ? [r.total] : [])]) {
    const ok = s.ms <= BUDGET[s.key] ? 'OK' : 'OVER';
    out.push(`  ${BUDGET_LABEL[s.key]}: ${s.ms} ms of ${BUDGET[s.key]} ms, ${ok}`);
  }
  if (!r.total) out.push('  Key release to first sound: needs the speech-to-text, Claude and voice numbers above.');
  out.push('');
  out.push(r.blockers.length ? 'Over budget:' : 'Every measured stage is within budget.');
  for (const b of r.blockers) out.push(`  ${b}`);
  return out.join('\n');
}

// ---------- helpers ----------

async function timeRuns(group: SpeedLine['group'], label: string, n: number, fn: () => Promise<number>): Promise<SpeedLine> {
  const runs: number[] = [];
  try {
    for (let i = 0; i < n; i++) runs.push(await fn());
  } catch (err) {
    if (runs.length === 0) return { group, label, runs, skipped: errText(err) };
  }
  return line(group, label, runs);
}

function line(group: SpeedLine['group'], label: string, runs: number[], detail?: string): SpeedLine {
  const m = median(runs);
  return {
    group,
    label,
    runs: runs.map((x) => Math.round(x)),
    ...(m !== undefined ? { ms: Math.round(m) } : {}),
    ...(detail ? { detail } : {}),
  };
}

function pointing(errors: number[], missed: number): string {
  const avg = errors.length ? errors.reduce((a, b) => a + b, 0) / errors.length : undefined;
  return `${avg === undefined ? 'n/a' : `${avg.toFixed(1)} px`}${missed ? `, ${missed} missed` : ''}`;
}

function fmt(ms: number | undefined): string {
  return ms === undefined ? 'n/a' : `${Math.round(ms)} ms`;
}

function errText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 160);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => execFile(cmd, args, (err) => (err ? reject(err) : resolve())));
}

async function save(report: SpeedReport): Promise<void> {
  try {
    const dir = join(app.getPath('userData'), 'logs');
    await mkdir(dir, { recursive: true });
    await appendFile(join(dir, 'speed-tests.jsonl'), JSON.stringify(report) + '\n');
  } catch (err) {
    log.warn('could not save report', { err: String(err) });
  }
}
