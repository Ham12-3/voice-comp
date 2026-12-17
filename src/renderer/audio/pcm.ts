// Pure PCM helpers shared by the mic worklet and playback (unit tested).

/** Float samples in [-1, 1] to signed 16-bit little-endian. */
export function floatToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i] ?? 0));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

/** Signed 16-bit little-endian bytes to float samples. Ignores a trailing odd byte. */
export function int16BytesToFloat(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const count = bytes.byteLength >> 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
  return out;
}

/** Root mean square level, 0..1. */
export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length);
}

/**
 * Streaming downsampler (e.g. 48 kHz mic to 16 kHz for STT). Averages the
 * input samples that fall in each output sample's window, which is a simple
 * low-pass filter and good enough for speech recognition.
 */
export class Downsampler {
  private readonly ratio: number;
  private pos = 0; // fractional input position of the next output window start
  private acc = 0;
  private accCount = 0;

  constructor(inRate: number, outRate: number) {
    if (outRate > inRate) throw new Error('Downsampler cannot upsample');
    this.ratio = inRate / outRate;
  }

  process(input: Float32Array): Float32Array {
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
      this.acc += input[i] ?? 0;
      this.accCount++;
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        out.push(this.acc / this.accCount);
        this.acc = 0;
        this.accCount = 0;
      }
    }
    return Float32Array.from(out);
  }
}
