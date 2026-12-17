// Free on-device speech models: Parakeet (listening), Kokoro (voice) and
// Silero VAD (hands-free turn detection). They are downloaded only when you
// ask, from the sherpa-onnx releases on GitHub, checked against the SHA-256
// GitHub publishes for each file, and unpacked into <userData>/models.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { LocalModelId, LocalModelStatus } from '../../../shared/localModels';
import { createLogger } from '../../logger';

const log = createLogger('models');

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';

export interface ModelSpec {
  id: LocalModelId;
  label: string;
  url: string;
  sha256: string;
  bytes: number;
  /** Folder (archives) or file name inside the models folder. */
  target: string;
  /** Files that must exist, relative to target, for it to count as installed. */
  files: string[];
}

export const MODELS: readonly ModelSpec[] = [
  {
    id: 'parakeet',
    label: 'NVIDIA Parakeet TDT 0.6B v2 (listening)',
    url: `${RELEASES}/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2`,
    sha256: '6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714',
    bytes: 482_440_461,
    target: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
    files: ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'],
  },
  {
    // Full precision: on Apple silicon it is about twice as fast as the int8
    // version (measured 0.51 s against 1.0 s for one sentence).
    id: 'kokoro',
    label: 'Kokoro 82M v1.0 (voice)',
    url: `${RELEASES}/tts-models/kokoro-multi-lang-v1_0.tar.bz2`,
    sha256: '60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4',
    bytes: 349_886_476,
    target: 'kokoro-multi-lang-v1_0',
    files: ['model.onnx', 'voices.bin', 'tokens.txt', 'lexicon-us-en.txt', 'espeak-ng-data'],
  },
  {
    id: 'vad',
    label: 'Silero VAD (hands-free)',
    url: `${RELEASES}/asr-models/silero_vad.onnx`,
    sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
    bytes: 643_854,
    target: 'silero_vad.onnx',
    files: [''],
  },
];

export const TOTAL_BYTES = MODELS.reduce((n, m) => n + m.bytes, 0);

export type Progress = (p: { id: LocalModelId; received: number; total: number; phase: 'downloading' | 'unpacking' }) => void;

export class ModelStore {
  private downloading: Promise<void> | undefined;

  constructor(
    readonly dir: string,
    private readonly specs: readonly ModelSpec[] = MODELS,
  ) {}

  /** Full path of a model's file or folder. */
  path(id: LocalModelId, file = ''): string {
    return join(this.dir, this.spec(id).target, file);
  }

  async installed(id: LocalModelId): Promise<boolean> {
    const s = this.spec(id);
    try {
      await Promise.all(s.files.map((f) => access(join(this.dir, s.target, f))));
      return true;
    } catch {
      return false;
    }
  }

  async status(): Promise<LocalModelStatus[]> {
    return Promise.all(this.specs.map(async (m) => ({ id: m.id, label: m.label, bytes: m.bytes, installed: await this.installed(m.id) })));
  }

  get busy(): boolean {
    return this.downloading !== undefined;
  }

  /** Downloads whatever is missing. One download at a time. */
  download(onProgress: Progress, signal: AbortSignal): Promise<void> {
    this.downloading ??= this.downloadMissing(onProgress, signal).finally(() => (this.downloading = undefined));
    return this.downloading;
  }

  async remove(): Promise<void> {
    if (this.downloading) throw new Error('A download is in progress.');
    await rm(this.dir, { recursive: true, force: true });
    log.info('models removed');
  }

  private spec(id: LocalModelId): ModelSpec {
    const s = this.specs.find((m) => m.id === id);
    if (!s) throw new Error(`unknown model ${id}`);
    return s;
  }

  private async downloadMissing(onProgress: Progress, signal: AbortSignal): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    for (const m of this.specs) {
      if (await this.installed(m.id)) continue;
      const t0 = Date.now();
      const part = join(this.dir, `${m.id}.part`);
      try {
        await fetchVerified(m, part, (received) => onProgress({ id: m.id, received, total: m.bytes, phase: 'downloading' }), signal);
        if (m.url.endsWith('.tar.bz2')) {
          onProgress({ id: m.id, received: m.bytes, total: m.bytes, phase: 'unpacking' });
          await rm(join(this.dir, m.target), { recursive: true, force: true });
          await untar(part, this.dir, signal);
          await rm(part, { force: true });
        } else {
          await rename(part, join(this.dir, m.target));
        }
      } catch (err) {
        await rm(part, { force: true });
        throw err;
      }
      if (!(await this.installed(m.id))) throw new Error(`${m.label}: files missing after unpacking`);
      log.info('model installed', { id: m.id, s: Math.round((Date.now() - t0) / 1000) });
    }
  }
}


/** Streams the file to disk while hashing it; rejects if the hash is wrong. */
async function fetchVerified(m: ModelSpec, file: string, onBytes: (n: number) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(m.url, { signal, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}) for ${m.label}`);
  const hash = createHash('sha256');
  const out = createWriteStream(file);
  let received = 0;
  let lastReport = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      received += chunk.length;
      if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
      if (received - lastReport > 2_000_000) {
        lastReport = received;
        onBytes(received);
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
  }
  onBytes(received);
  const digest = hash.digest('hex');
  if (digest !== m.sha256) {
    throw new Error(`${m.label}: the download is damaged or was changed (SHA-256 mismatch). Nothing was installed.`);
  }
  const size = (await stat(file)).size;
  log.info('downloaded and verified', { id: m.id, mb: Math.round(size / 1e6) });
}

/** The system `tar` (macOS, and Windows 10 and later) unpacks .tar.bz2. */
function untar(archive: string, dir: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xjf', archive, '-C', dir], { signal, windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-400)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Unpacking failed (${code}): ${stderr.trim()}`))));
  });
}
