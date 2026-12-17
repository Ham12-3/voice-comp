// AudioWorklet: takes the mic at the context's rate, downsamples to 16 kHz,
// and posts 80 ms frames of 16-bit PCM (what Deepgram Flux recommends) plus a
// level for the listening animation. Bundled by Vite as a separate file.

import { Downsampler, floatToInt16, rms } from './pcm';

// Worklet globals are not in TypeScript's DOM lib.
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: new () => unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const OUT_RATE = 16000;
const FRAME_SAMPLES = (OUT_RATE * 80) / 1000; // 1280 samples = 2560 bytes

class MicProcessor extends AudioWorkletProcessor {
  private readonly down = new Downsampler(sampleRate, OUT_RATE);
  private buffer = new Float32Array(FRAME_SAMPLES);
  private filled = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data === 'flush') this.flush(true);
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    const samples = this.down.process(channel);
    let offset = 0;
    while (offset < samples.length) {
      const n = Math.min(FRAME_SAMPLES - this.filled, samples.length - offset);
      this.buffer.set(samples.subarray(offset, offset + n), this.filled);
      this.filled += n;
      offset += n;
      if (this.filled === FRAME_SAMPLES) this.flush(false);
    }
    return true;
  }

  private flush(final: boolean): void {
    if (this.filled > 0) {
      const frame = this.buffer.subarray(0, this.filled);
      const pcm = floatToInt16(frame);
      this.port.postMessage({ pcm: pcm.buffer, level: rms(frame) }, [pcm.buffer]);
      this.buffer = new Float32Array(FRAME_SAMPLES);
      this.filled = 0;
    }
    if (final) this.port.postMessage({ flushed: true });
  }
}

registerProcessor('mic-processor', MicProcessor);
