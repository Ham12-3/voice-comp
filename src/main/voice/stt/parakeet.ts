// Listening with NVIDIA Parakeet on this computer (sherpa-onnx). Parakeet is
// not a streaming model, so:
// - push to talk: the audio so far is transcribed about once a second for the
//   live caption, and all of it once more when you let go (50 to 200 ms on
//   the dev Mac for a 2 to 7 second question);
// - hands-free: Silero VAD finds where speech starts and stops, and each
//   finished stretch of speech is transcribed.
// A third of a second of silence is added before the final pass: without it
// Parakeet sometimes drops the last word.

import type { OfflineRecognizer, Vad } from 'sherpa-onnx-node';
import { config } from '../../config';
import { createLogger } from '../../logger';
import { concatFloat, pcm16ToFloat, type LocalEngines } from '../local/engines';
import type { ListenCallbacks, ListenSession, SttCallbacks, SttClient, SttSession } from './types';

const log = createLogger('parakeet');

const RATE = 16000;
const TAIL = Math.round(0.3 * RATE);

export class ParakeetStt implements SttClient {
  readonly name = 'parakeet';

  constructor(private readonly engines: LocalEngines) {}

  /** Loads the model in the background so the first question is quick. */
  warm(): void {
    this.engines.getRecognizer().catch((err: unknown) => log.warn('could not load Parakeet', { err: String(err) }));
  }

  start(cb: SttCallbacks): SttSession {
    return new PushToTalkSession(this.engines.getRecognizer(), cb);
  }

  listen(cb: ListenCallbacks): ListenSession {
    return new VadListenSession(this.engines, cb);
  }
}

/** Transcribes floats; the recognizer is shared, so calls are serialized. */
let queue: Promise<unknown> = Promise.resolve();
function transcribe(rec: OfflineRecognizer, samples: Float32Array): Promise<string> {
  const run = queue.then(async () => {
    const s = rec.createStream();
    s.acceptWaveform({ samples, sampleRate: RATE });
    await rec.decodeAsync(s);
    return rec.getResult(s).text.trim();
  });
  queue = run.catch(() => undefined);
  return run;
}

class PushToTalkSession implements SttSession {
  private readonly parts: Float32Array[] = [];
  private samples = 0;
  private lastPartialAt = 0;
  private partialBusy = false;
  private cancelled = false;
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly rec: Promise<OfflineRecognizer>,
    private readonly cb: SttCallbacks,
  ) {
    rec.catch((err: unknown) => cb.onError(err instanceof Error ? err : new Error(String(err))));
    this.timer = setInterval(() => void this.partial(), config.local.partialEveryMs);
  }

  pushAudio(pcm: Buffer): void {
    if (this.cancelled) return;
    const f = pcm16ToFloat(pcm);
    this.parts.push(f);
    this.samples += f.length;
  }

  async finish(): Promise<string> {
    clearInterval(this.timer);
    if (this.cancelled || this.samples === 0) return '';
    const rec = await this.rec;
    return transcribe(rec, concatFloat(this.parts, TAIL));
  }

  cancel(): void {
    this.cancelled = true;
    clearInterval(this.timer);
  }

  /** Live caption: skipped while one is still running, or nothing new came in. */
  private async partial(): Promise<void> {
    if (this.partialBusy || this.cancelled || this.samples - this.lastPartialAt < RATE / 2) return;
    this.partialBusy = true;
    this.lastPartialAt = this.samples;
    try {
      const text = await transcribe(await this.rec, concatFloat(this.parts));
      if (!this.cancelled && text) this.cb.onPartial(text);
    } catch {
      // the final pass reports errors
    } finally {
      this.partialBusy = false;
    }
  }
}

/** Hands-free: Silero VAD decides where each turn starts and ends. */
class VadListenSession implements ListenSession {
  private vad: Vad | undefined;
  private rec: OfflineRecognizer | undefined;
  private closed = false;
  private pending = new Float32Array(0);
  private speaking = false;
  /** The current turn's audio, for live captions. */
  private turnParts: Float32Array[] = [];
  private turnSamples = 0;
  private lastUpdateAt = 0;
  private updateBusy = false;
  /** Audio from just before speech was detected, so the first word is kept. */
  private preroll: Float32Array[] = [];

  constructor(
    engines: LocalEngines,
    private readonly cb: ListenCallbacks,
  ) {
    void (async () => {
      try {
        const [sherpa, rec] = await Promise.all([engines.lib(), engines.getRecognizer()]);
        if (this.closed) return;
        this.rec = rec;
        this.vad = new sherpa.Vad(engines.vadConfig(), 60);
      } catch (err) {
        this.end(err instanceof Error ? err : new Error(String(err)));
      }
    })();
  }

  pushAudio(pcm: Buffer): void {
    const vad = this.vad;
    if (this.closed || !vad) return;
    const f = pcm16ToFloat(pcm);
    // The VAD takes exact 512-sample windows.
    const all = new Float32Array(this.pending.length + f.length);
    all.set(this.pending);
    all.set(f, this.pending.length);
    let o = 0;
    for (; o + 512 <= all.length; o += 512) {
      const win = all.subarray(o, o + 512);
      vad.acceptWaveform(win);
      this.track(win.slice(), vad.isDetected());
      while (!vad.isEmpty()) {
        const seg = vad.front(false);
        vad.pop();
        this.turnDone(seg.samples);
      }
    }
    this.pending = all.slice(o);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.vad?.reset();
    this.cb.onClosed();
  }

  private track(win: Float32Array, detected: boolean): void {
    if (detected && !this.speaking) {
      this.speaking = true;
      this.turnParts = [...this.preroll];
      this.turnSamples = this.turnParts.reduce((n, p) => n + p.length, 0);
      this.lastUpdateAt = 0;
      this.cb.onTurnStart();
    }
    if (this.speaking) {
      this.turnParts.push(win);
      this.turnSamples += win.length;
      if (this.turnSamples - this.lastUpdateAt >= (config.local.partialEveryMs / 1000) * RATE) void this.update();
    } else {
      this.preroll.push(win);
      if (this.preroll.length > 10) this.preroll.shift(); // about 0.3 s
    }
  }

  private async update(): Promise<void> {
    if (this.updateBusy || !this.rec) return;
    this.updateBusy = true;
    this.lastUpdateAt = this.turnSamples;
    const turn = this.turnParts;
    try {
      const text = await transcribe(this.rec, concatFloat(turn));
      if (this.speaking && turn === this.turnParts && text && !this.closed) this.cb.onUpdate(text);
    } catch {
      // the final pass reports errors
    } finally {
      this.updateBusy = false;
    }
  }

  private turnDone(segment: Float32Array): void {
    this.speaking = false;
    this.turnParts = [];
    this.preroll = [];
    const rec = this.rec;
    if (!rec) return;
    const samples = new Float32Array(segment.length + TAIL);
    samples.set(segment);
    transcribe(rec, samples).then(
      (text) => {
        if (!this.closed) this.cb.onTurnEnd(text);
      },
      (err: unknown) => this.end(err instanceof Error ? err : new Error(String(err))),
    );
  }

  private end(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    log.error('listening stopped', { err: err.message });
    this.cb.onClosed(err);
  }
}
