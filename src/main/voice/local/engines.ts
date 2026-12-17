// Loads the on-device models once, in the background, and keeps them loaded.
// Parakeet uses about 0.7 GB of memory and Kokoro about 0.4 GB, so each is
// loaded only when it is the chosen provider.

import { readFile } from 'node:fs/promises';
import type { OfflineRecognizer, OfflineTts, VadConfig } from 'sherpa-onnx-node';
import { config } from '../../config';
import { createLogger } from '../../logger';
import type { ModelStore } from './models';

const log = createLogger('local-engines');

type Sherpa = typeof import('sherpa-onnx-node');

export class LocalEngines {
  private sherpa: Promise<Sherpa> | undefined;
  private recognizer: Promise<OfflineRecognizer> | undefined;
  private tts: Promise<OfflineTts> | undefined;
  private lexicon: Promise<Set<string>> | undefined;

  constructor(readonly store: ModelStore) {}

  lib(): Promise<Sherpa> {
    this.sherpa ??= import('sherpa-onnx-node').then((m) => (('default' in m ? m.default : m) as Sherpa));
    return this.sherpa;
  }

  getRecognizer(): Promise<OfflineRecognizer> {
    this.recognizer ??= this.load('parakeet', async (s) => {
      const p = (f: string) => this.store.path('parakeet', f);
      return s.OfflineRecognizer.createAsync({
        featConfig: { sampleRate: 16000, featureDim: 80 },
        modelConfig: {
          transducer: { encoder: p('encoder.int8.onnx'), decoder: p('decoder.int8.onnx'), joiner: p('joiner.int8.onnx') },
          tokens: p('tokens.txt'),
          numThreads: config.local.threads,
          provider: 'cpu',
          modelType: 'nemo_transducer',
          debug: 0,
        },
        decodingMethod: 'greedy_search',
      });
    }).catch((err: unknown) => {
      this.recognizer = undefined;
      throw err;
    });
    return this.recognizer;
  }

  getTts(): Promise<OfflineTts> {
    this.tts ??= this.load('kokoro', async (s) => {
      const p = (f: string) => this.store.path('kokoro', f);
      return s.OfflineTts.createAsync({
        model: {
          kokoro: {
            model: p('model.onnx'),
            voices: p('voices.bin'),
            tokens: p('tokens.txt'),
            // sherpa-onnx 2.x reads pronunciations from the lexicons only.
            lexicon: `${p('lexicon-us-en.txt')},${p('lexicon-gb-en.txt')}`,
          },
          numThreads: config.local.threads,
          provider: 'cpu',
          debug: 0,
        },
        maxNumSentences: 1,
      });
    }).catch((err: unknown) => {
      this.tts = undefined;
      throw err;
    });
    return this.tts;
  }

  /** Every word Kokoro can say (its US and UK word lists), lower case. */
  getLexicon(): Promise<Set<string>> {
    this.lexicon ??= Promise.all(
      ['lexicon-us-en.txt', 'lexicon-gb-en.txt'].map((f) => readFile(this.store.path('kokoro', f), 'utf8')),
    ).then(
      (texts) => {
        const words = new Set<string>();
        for (const t of texts) {
          for (const line of t.split('\n')) {
            const sp = line.indexOf(' ');
            if (sp > 0) words.add(line.slice(0, sp).toLowerCase());
          }
        }
        return words;
      },
      (err: unknown) => {
        this.lexicon = undefined;
        throw err;
      },
    );
    return this.lexicon;
  }

  vadConfig(): VadConfig {
    const h = config.local.vad;
    return {
      sileroVad: {
        model: this.store.path('vad'),
        threshold: h.threshold,
        minSilenceDuration: h.endSilenceMs / 1000,
        minSpeechDuration: h.minSpeechMs / 1000,
        windowSize: 512,
        maxSpeechDuration: 30,
      },
      sampleRate: 16000,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    };
  }

  private async load<T>(id: 'parakeet' | 'kokoro', make: (s: Sherpa) => Promise<T>): Promise<T> {
    if (!(await this.store.installed(id))) throw new Error('The free voice models are not downloaded. Download them in Settings.');
    const t0 = Date.now();
    const engine = await make(await this.lib());
    log.info(`${id} loaded`, { ms: Date.now() - t0 });
    return engine;
  }
}

/** 16-bit PCM (little endian) to floats in [-1, 1]. */
export function pcm16ToFloat(pcm: Buffer): Float32Array {
  const n = pcm.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = pcm.readInt16LE(i * 2) / 32768;
  return out;
}

/** Floats in [-1, 1] to 16-bit PCM (little endian). */
export function floatToPcm16(samples: Float32Array): Buffer {
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]! * 32768))), i * 2);
  }
  return out;
}

export function concatFloat(parts: Float32Array[], extraSilence = 0): Float32Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Float32Array(n + extraSilence);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
