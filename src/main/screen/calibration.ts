// Pointing calibration (spec section 7): render a fake app at 1280x800, ask
// Claude to point at 5 controls, and measure how far off it is. Runs once
// with PNG and once with JPEG so we can compare accuracy, size and speed.
// Target: under 10 px average error.
//
// This makes 10 small Claude calls with your key, so it only runs when you
// pick it from the menu.

import { app, BrowserWindow, nativeImage } from 'electron';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ClaudeClient, ImageInput } from '../agent/claudeClient';
import { PointTagParser } from '../agent/pointTags';
import { GUIDE_PROMPT, guideUserText } from '../agent/prompts';
import { config } from '../config';
import { createLogger } from '../logger';
import { buildCalibrationPage, questionFor, type CalibrationTarget } from './calibrationPage';

const log = createLogger('calibration');
const WIDTH = 1280;
const HEIGHT = 800;

export interface TargetResult {
  label: string;
  truth: { x: number; y: number };
  answer?: { x: number; y: number };
  errorPx?: number;
  firstTokenMs?: number;
  totalMs: number;
  error?: string;
}

export interface FormatResult {
  format: 'png' | 'jpeg';
  bytes: number;
  avgErrorPx: number | undefined;
  maxErrorPx: number | undefined;
  missed: number;
  avgFirstTokenMs: number | undefined;
  avgTotalMs: number;
  targets: TargetResult[];
}

export interface CalibrationReport {
  ts: string;
  model: string;
  seed: number;
  size: { width: number; height: number };
  results: FormatResult[];
}

export async function runPointingTest(claude: ClaudeClient, seed = Date.now() % 1_000_000): Promise<CalibrationReport> {
  const { html, targets } = buildCalibrationPage(seed);
  const { image, truth } = await renderCalibrationPage(html, targets);

  const results: FormatResult[] = [];
  for (const format of ['png', 'jpeg'] as const) {
    const input: ImageInput =
      format === 'png'
        ? { data: image.toPNG(), mediaType: 'image/png' }
        : { data: image.toJPEG(config.screen.jpegQuality), mediaType: 'image/jpeg' };
    const perTarget = await Promise.all(
      targets.map((t) => askOne(claude, input, t, truth.get(t.label)!)),
    );
    results.push(summarize(format, input.data.length, perTarget));
  }

  const report: CalibrationReport = {
    ts: new Date().toISOString(),
    model: config.llm.guideModel,
    seed,
    size: { width: WIDTH, height: HEIGHT },
    results,
  };
  await save(report);
  log.info('done', results.map((r) => ({ format: r.format, avg: r.avgErrorPx, max: r.maxErrorPx, missed: r.missed })));
  return report;
}

/** Plain-text summary for a dialog. */
export function describeReport(r: CalibrationReport): string {
  const lines = r.results.map((f) => {
    const avg = f.avgErrorPx === undefined ? 'n/a' : `${f.avgErrorPx.toFixed(1)} px`;
    const max = f.maxErrorPx === undefined ? 'n/a' : `${f.maxErrorPx.toFixed(1)} px`;
    const pass = f.avgErrorPx !== undefined && f.avgErrorPx < 10 && f.missed === 0 ? 'PASS' : 'FAIL';
    const speed = f.avgFirstTokenMs === undefined ? '' : `, first token ${Math.round(f.avgFirstTokenMs)} ms`;
    return `${f.format.toUpperCase()} (${Math.round(f.bytes / 1024)} KB): average ${avg}, worst ${max}, missed ${f.missed}/${f.targets.length}${speed} -> ${pass}`;
  });
  const misses = r.results
    .flatMap((f) => f.targets.filter((t) => (t.errorPx ?? Infinity) >= 15).map((t) => `${f.format} "${t.label}": ${t.errorPx === undefined ? t.error ?? 'no point' : `${t.errorPx.toFixed(0)} px off`}`))
    .slice(0, 6);
  return [
    `Model ${r.model}, ${r.size.width}x${r.size.height}, target under 10 px average.`,
    '',
    ...lines,
    ...(misses.length ? ['', 'Largest misses:', ...misses] : []),
  ].join('\n');
}

export async function renderCalibrationPage(
  html: string,
  targets: CalibrationTarget[],
): Promise<{ image: Electron.NativeImage; truth: Map<string, { x: number; y: number }> }> {
  const win = new BrowserWindow({
    show: false,
    width: WIDTH,
    height: HEIGHT,
    useContentSize: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, javascript: true },
  });
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    // Let fonts and layout settle.
    await new Promise((r) => setTimeout(r, 300));
    const rects = (await win.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('[data-t]')).map(e => { const r = e.getBoundingClientRect(); return { label: e.dataset.t, x: r.x + r.width / 2, y: r.y + r.height / 2 }; })`,
    )) as Array<{ label: string; x: number; y: number }>;
    const truth = new Map(rects.map((r) => [r.label, { x: r.x, y: r.y }]));
    for (const t of targets) if (!truth.has(t.label)) throw new Error(`Target ${t.label} not on the page`);

    let image = await win.webContents.capturePage();
    if (image.isEmpty()) throw new Error('The test page rendered empty');
    const size = image.getSize();
    if (size.width !== WIDTH || size.height !== HEIGHT) {
      image = image.resize({ width: WIDTH, height: HEIGHT, quality: 'best' });
    }
    // Re-encode once so both formats start from the same pixels.
    return { image: nativeImage.createFromBuffer(image.toPNG()), truth };
  } finally {
    win.destroy();
  }
}

async function askOne(
  claude: ClaudeClient,
  image: ImageInput,
  target: CalibrationTarget,
  truth: { x: number; y: number },
): Promise<TargetResult> {
  const started = performance.now();
  let firstToken: number | undefined;
  let text = '';
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 30_000);
  try {
    await claude.stream({
      system: GUIDE_PROMPT,
      history: [],
      user: guideUserText({ width: WIDTH, height: HEIGHT }, questionFor(target)),
      image,
      signal: abort.signal,
      onText: (d) => {
        firstToken ??= performance.now();
        text += d;
      },
    });
  } catch (err) {
    return { label: target.label, truth, totalMs: performance.now() - started, error: String(err) };
  } finally {
    clearTimeout(timer);
  }
  const parser = new PointTagParser();
  const point = [...parser.push(text), ...parser.flush()].find((s) => s.type === 'point');
  const result: TargetResult = {
    label: target.label,
    truth,
    totalMs: Math.round(performance.now() - started),
  };
  if (firstToken !== undefined) result.firstTokenMs = Math.round(firstToken - started);
  if (point?.type === 'point') {
    result.answer = { x: point.x, y: point.y };
    result.errorPx = Math.round(Math.hypot(point.x - truth.x, point.y - truth.y) * 10) / 10;
  } else {
    result.error = `no point in: ${text.slice(0, 120)}`;
  }
  return result;
}

function summarize(format: 'png' | 'jpeg', bytes: number, targets: TargetResult[]): FormatResult {
  const errors = targets.flatMap((t) => (t.errorPx === undefined ? [] : [t.errorPx]));
  const firsts = targets.flatMap((t) => (t.firstTokenMs === undefined ? [] : [t.firstTokenMs]));
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
  return {
    format,
    bytes,
    avgErrorPx: avg(errors),
    maxErrorPx: errors.length ? Math.max(...errors) : undefined,
    missed: targets.length - errors.length,
    avgFirstTokenMs: avg(firsts),
    avgTotalMs: avg(targets.map((t) => t.totalMs)) ?? 0,
    targets,
  };
}

async function save(report: CalibrationReport): Promise<void> {
  try {
    const dir = join(app.getPath('userData'), 'logs');
    await mkdir(dir, { recursive: true });
    await appendFile(join(dir, 'calibration.jsonl'), JSON.stringify(report) + '\n');
  } catch (err) {
    log.warn('could not save report', { err: String(err) });
  }
}
