import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile, mkdir, readdir } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/main/secrets', () => ({ getSecret: () => undefined }));

import { config, defaultConfig, type AppConfig } from '../src/main/config';
import { applySettings, settingsFrom } from '../src/main/settings';
import { stagesFrom, type SpeedLine } from '../src/main/speed/speedTest';
import { concatFloat, floatToPcm16, pcm16ToFloat } from '../src/main/voice/local/engines';
import { ModelStore, type ModelSpec } from '../src/main/voice/local/models';
import { activeStt, activeVoice } from '../src/main/voice/providers';
import { splitFirst } from '../src/main/voice/tts/kokoro';
import { KOKORO_VOICES, kokoroSpeakerId } from '../src/shared/localModels';

describe('splitFirst (Kokoro first chunk)', () => {
  it('keeps short sentences whole', () => {
    expect(splitFirst('Twelve times nine is 108.')).toEqual(['Twelve times nine is 108.']);
  });
  it('splits a long sentence at its first pause after two words', () => {
    expect(splitFirst('Sure, open System Settings and click Wallpaper in the sidebar.')).toEqual([
      'Sure, open System Settings and click Wallpaper in the sidebar.',
    ]);
    expect(splitFirst('Open System Settings, then click Wallpaper in the sidebar on the left.')).toEqual([
      'Open System Settings,',
      'then click Wallpaper in the sidebar on the left.',
    ]);
  });
  it('keeps a long sentence whole when there is no early pause', () => {
    const s = 'Open the menu at the top of the window and pick the second item, then wait.';
    expect(splitFirst(s)).toEqual([s]);
  });
  it('never leaves a tiny tail', () => {
    const s = 'One two three four five six seven, eight.';
    expect(splitFirst(s)).toEqual([s]);
  });
});

describe('PCM conversion', () => {
  it('round-trips 16-bit samples', () => {
    const pcm = Buffer.alloc(8);
    [0, 32767, -32768, 1234].forEach((v, i) => pcm.writeInt16LE(v, i * 2));
    const back = floatToPcm16(pcm16ToFloat(pcm));
    expect([0, 1, 2, 3].map((i) => back.readInt16LE(i * 2))).toEqual([0, 32767, -32768, 1234]);
  });
  it('clips out-of-range floats', () => {
    const out = floatToPcm16(new Float32Array([2, -2]));
    expect(out.readInt16LE(0)).toBe(32767);
    expect(out.readInt16LE(2)).toBe(-32768);
  });
  it('joins parts and adds silence', () => {
    const j = concatFloat([new Float32Array([1, 2]), new Float32Array([3])], 2);
    expect(Array.from(j)).toEqual([1, 2, 3, 0, 0]);
  });
});

describe('Kokoro voices', () => {
  it('lists the 28 English voices in speaker order', () => {
    expect(KOKORO_VOICES).toHaveLength(28);
    expect(kokoroSpeakerId('af_heart')).toBe(3);
    expect(kokoroSpeakerId('bm_lewis')).toBe(27);
    expect(kokoroSpeakerId('nope')).toBe(3);
    expect(KOKORO_VOICES[24]!.name).toBe('Daniel (British male)');
  });
});

describe('ModelStore', () => {
  let server: Server;
  let base = '';
  const files = new Map<string, Buffer>();
  let dir = '';

  beforeAll(async () => {
    // A small .tar.bz2 with one folder, built with the system tar.
    const src = await mkdtemp(join(tmpdir(), 'vb-src-'));
    await mkdir(join(src, 'pack'));
    await writeFile(join(src, 'pack', 'a.txt'), 'hello');
    execFileSync('tar', ['-cjf', join(src, 'pack.tar.bz2'), '-C', src, 'pack']);
    files.set('/pack.tar.bz2', await readFile(join(src, 'pack.tar.bz2')));
    files.set('/one.onnx', Buffer.from('model-bytes'));
    await rm(src, { recursive: true, force: true });
    server = createServer((req, res) => {
      const body = files.get(req.url ?? '');
      if (!body) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-length': body.length }).end(body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const specs = (): ModelSpec[] => [
    {
      id: 'parakeet',
      label: 'pack',
      url: `${base}/pack.tar.bz2`,
      sha256: sha(files.get('/pack.tar.bz2')!),
      bytes: files.get('/pack.tar.bz2')!.length,
      target: 'pack',
      files: ['a.txt'],
    },
    {
      id: 'vad',
      label: 'one',
      url: `${base}/one.onnx`,
      sha256: sha(files.get('/one.onnx')!),
      bytes: 11,
      target: 'one.onnx',
      files: [''],
    },
  ];

  it('downloads, checks and unpacks what is missing', async () => {
    dir = await mkdtemp(join(tmpdir(), 'vb-models-'));
    const store = new ModelStore(dir, specs());
    expect(await store.installed('parakeet')).toBe(false);
    const seen: string[] = [];
    await store.download((p) => seen.push(`${p.id}:${p.phase}`), new AbortController().signal);
    expect(await store.installed('parakeet')).toBe(true);
    expect(await store.installed('vad')).toBe(true);
    expect(await readFile(store.path('parakeet', 'a.txt'), 'utf8')).toBe('hello');
    expect(seen).toContain('parakeet:unpacking');
    expect((await readdir(dir)).sort()).toEqual(['one.onnx', 'pack']); // no .part left
  });

  it('refuses a file whose SHA-256 does not match, and installs nothing', async () => {
    dir = await mkdtemp(join(tmpdir(), 'vb-models-'));
    const bad = specs().map((s) => (s.id === 'vad' ? { ...s, sha256: '0'.repeat(64) } : s)).reverse();
    const store = new ModelStore(dir, bad);
    await expect(store.download(() => undefined, new AbortController().signal)).rejects.toThrow(/SHA-256/);
    expect(await store.installed('vad')).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it('reports HTTP errors', async () => {
    dir = await mkdtemp(join(tmpdir(), 'vb-models-'));
    const store = new ModelStore(dir, [{ ...specs()[1]!, url: `${base}/missing` }]);
    await expect(store.download(() => undefined, new AbortController().signal)).rejects.toThrow(/HTTP 404/);
  });
});

describe('provider choice', () => {
  const saved = structuredClone({ stt: config.stt.provider, tts: config.tts.provider, muted: config.tts.muted });
  afterEach(() => {
    config.stt.provider = saved.stt;
    config.tts.provider = saved.tts;
    config.tts.muted = saved.muted;
  });
  const none = { localStt: false, localVoice: false };
  const both = { localStt: true, localVoice: true };

  it('auto prefers the free models once downloaded', () => {
    config.stt.provider = 'auto';
    config.tts.provider = 'auto';
    expect(activeStt(both, true)).toBe('parakeet');
    expect(activeVoice(both, true)).toBe('kokoro');
    expect(activeStt(none, true)).toBe('deepgram');
    expect(activeStt(none, false)).toBe('none');
    expect(activeVoice(none, true)).toBe('elevenlabs');
    expect(activeVoice(none, false)).toBe('system');
  });
  it('respects an explicit choice and mute', () => {
    config.stt.provider = 'deepgram';
    config.tts.provider = 'elevenlabs';
    expect(activeStt(both, true)).toBe('deepgram');
    expect(activeVoice(both, true)).toBe('elevenlabs');
    config.tts.muted = true;
    expect(activeVoice(both, true)).toBe('muted');
  });
});

describe('local voice settings', () => {
  const fresh = (): AppConfig => structuredClone(defaultConfig);
  it('defaults to auto and the Heart voice', () => {
    expect(settingsFrom(fresh())).toMatchObject({ sttProvider: 'auto', voiceProvider: 'auto', kokoroVoice: 'af_heart' });
  });
  it('accepts known choices and ignores bad ones', () => {
    const c = fresh();
    applySettings(c, { sttProvider: 'parakeet', voiceProvider: 'kokoro', kokoroVoice: 'bm_george' });
    expect(settingsFrom(c)).toMatchObject({ sttProvider: 'parakeet', voiceProvider: 'kokoro', kokoroVoice: 'bm_george' });
    applySettings(c, { sttProvider: 'whisper', kokoroVoice: 'zz_nobody' });
    expect(settingsFrom(c)).toMatchObject({ sttProvider: 'parakeet', kokoroVoice: 'bm_george' });
  });
});

describe('speed estimate uses the active providers', () => {
  const l = (group: SpeedLine['group'], label: string, ms: number): SpeedLine => ({ group, label, ms, runs: [ms] });
  const lines = [
    l('speech-to-text', 'Deepgram Flux: key release to final transcript', 250),
    l('speech-to-text', 'Parakeet (on this computer): key release to final transcript', 120),
    l('voice', 'ElevenLabs, connection opened on key-down', 200),
    l('voice', 'Kokoro (on this computer)', 300),
  ];
  it('picks Parakeet and Kokoro when they are in use', () => {
    const s = stagesFrom(lines, { stt: 'parakeet', voice: 'kokoro' });
    expect(s.find((x) => x.key === 'releaseToFinal')!.ms).toBe(120);
    expect(s.find((x) => x.key === 'sentenceToAudio')!.ms).toBe(300);
  });
  it('picks Deepgram and ElevenLabs when they are in use', () => {
    const s = stagesFrom(lines, { stt: 'deepgram', voice: 'elevenlabs' });
    expect(s.find((x) => x.key === 'releaseToFinal')!.ms).toBe(250);
    expect(s.find((x) => x.key === 'sentenceToAudio')!.ms).toBe(200);
  });
});
