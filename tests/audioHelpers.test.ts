import { describe, expect, it } from 'vitest';
import { FluxTranscript } from '../src/main/voice/stt/fluxTranscript';
import { PcmAligner } from '../src/main/voice/tts/pcmAligner';
import { parseWav } from '../src/main/voice/tts/wav';
import { AsyncQueue } from '../src/main/util/asyncQueue';
import { ChatHistory } from '../src/main/agent/history';
import { Downsampler, floatToInt16, int16BytesToFloat, rms } from '../src/renderer/audio/pcm';

describe('pcm helpers', () => {
  it('converts float to int16 and back', () => {
    const f = Float32Array.from([0, 0.5, -0.5, 1, -1, 2]);
    const i = floatToInt16(f);
    expect(Array.from(i)).toEqual([0, 16384, -16384, 32767, -32768, 32767]);
    const back = int16BytesToFloat(new Uint8Array(i.buffer));
    expect(back[1]).toBeCloseTo(0.5, 3);
    expect(back[4]).toBe(-1);
  });

  it('ignores a trailing odd byte', () => {
    expect(int16BytesToFloat(new Uint8Array([0, 64, 7])).length).toBe(1);
  });

  it('computes rms', () => {
    expect(rms(new Float32Array())).toBe(0);
    expect(rms(Float32Array.from([1, -1, 1, -1]))).toBe(1);
  });

  it('downsamples 48 kHz to 16 kHz across calls without drift', () => {
    const d = new Downsampler(48000, 16000);
    let total = 0;
    for (let i = 0; i < 100; i++) total += d.process(new Float32Array(128)).length;
    expect(total).toBe(Math.floor((100 * 128) / 3));
  });

  it('downsamples 44.1 kHz to 16 kHz with the right count', () => {
    const d = new Downsampler(44100, 16000);
    const out = d.process(new Float32Array(44100));
    expect(Math.abs(out.length - 16000)).toBeLessThanOrEqual(1);
  });

  it('averages a constant signal to the same value', () => {
    const d = new Downsampler(48000, 16000);
    const out = d.process(new Float32Array(300).fill(0.25));
    expect(out.every((v) => Math.abs(v - 0.25) < 1e-6)).toBe(true);
  });
});

describe('PcmAligner', () => {
  it('carries an odd byte into the next chunk', () => {
    const a = new PcmAligner();
    expect(a.push(Buffer.from([1, 2, 3])).length).toBe(2);
    const next = a.push(Buffer.from([4, 5, 6]));
    expect(Array.from(next)).toEqual([3, 4, 5, 6]);
  });
});

describe('parseWav', () => {
  function wav(sampleRate: number, samples: number[], extraChunk = false): Buffer {
    const data = Buffer.alloc(samples.length * 2);
    samples.forEach((s, i) => data.writeInt16LE(s, i * 2));
    const fmt = Buffer.alloc(24);
    fmt.write('fmt ', 0, 'ascii');
    fmt.writeUInt32LE(16, 4);
    fmt.writeUInt16LE(1, 8);
    fmt.writeUInt16LE(1, 10);
    fmt.writeUInt32LE(sampleRate, 12);
    fmt.writeUInt32LE(sampleRate * 2, 16);
    fmt.writeUInt16LE(2, 20);
    fmt.writeUInt16LE(16, 22);
    const extra = extraChunk ? Buffer.concat([Buffer.from('FLLR'), Buffer.from([3, 0, 0, 0, 9, 9, 9, 0])]) : Buffer.alloc(0);
    const dataHdr = Buffer.alloc(8);
    dataHdr.write('data', 0, 'ascii');
    dataHdr.writeUInt32LE(data.length, 4);
    const body = Buffer.concat([Buffer.from('WAVE'), fmt, extra, dataHdr, data]);
    const riff = Buffer.alloc(8);
    riff.write('RIFF', 0, 'ascii');
    riff.writeUInt32LE(body.length, 4);
    return Buffer.concat([riff, body]);
  }

  it('reads sample rate and PCM', () => {
    const r = parseWav(wav(22050, [1, -2, 3]));
    expect(r.sampleRate).toBe(22050);
    expect(r.channels).toBe(1);
    expect(r.pcm.readInt16LE(2)).toBe(-2);
    expect(r.pcm.length).toBe(6);
  });

  it('skips unknown chunks, including odd-sized ones', () => {
    expect(parseWav(wav(16000, [5, 6], true)).pcm.length).toBe(4);
  });

  it('rejects non-WAV data', () => {
    expect(() => parseWav(Buffer.from('hello world, not a wav'))).toThrow();
  });
});

describe('FluxTranscript', () => {
  it('joins finished turns and the current one', () => {
    const t = new FluxTranscript();
    t.apply({ event: 'StartOfTurn', turn_index: 0, transcript: '' });
    t.apply({ event: 'Update', turn_index: 0, transcript: 'what is' });
    expect(t.text).toBe('what is');
    expect(t.settled).toBe(false);
    t.apply({ event: 'EndOfTurn', turn_index: 0, transcript: 'What is' });
    t.apply({ event: 'Update', turn_index: 1, transcript: '12 times 9' });
    expect(t.text).toBe('What is 12 times 9');
    t.apply({ event: 'EndOfTurn', turn_index: 1, transcript: '12 times 9?' });
    expect(t.text).toBe('What is 12 times 9?');
    expect(t.settled).toBe(true);
  });

  it('ignores late updates for a finished turn', () => {
    const t = new FluxTranscript();
    t.apply({ event: 'EndOfTurn', turn_index: 0, transcript: 'Hello.' });
    t.apply({ event: 'Update', turn_index: 0, transcript: 'Hel' });
    expect(t.text).toBe('Hello.');
  });
});

describe('AsyncQueue', () => {
  it('delivers pushed items in order, then ends', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    setTimeout(() => {
      q.push(2);
      q.end();
    }, 5);
    const got: number[] = [];
    for await (const n of q) got.push(n);
    expect(got).toEqual([1, 2]);
  });

  it('rejects a waiting consumer on fail', async () => {
    const q = new AsyncQueue<number>();
    const it = q[Symbol.asyncIterator]();
    const p = it.next();
    q.fail(new Error('boom'));
    await expect(p).rejects.toThrow('boom');
  });

  it('ignores pushes after end', async () => {
    const q = new AsyncQueue<number>();
    q.end();
    q.push(1);
    const got: number[] = [];
    for await (const n of q) got.push(n);
    expect(got).toEqual([]);
  });
});

describe('ChatHistory', () => {
  it('keeps the last N turns as alternating messages', () => {
    const h = new ChatHistory(2);
    h.add({ user: 'a', assistant: 'A' });
    h.add({ user: 'b', assistant: '' });
    h.add({ user: 'c', assistant: 'C' });
    expect(h.messages()).toEqual([
      { role: 'user', content: 'b' },
      { role: 'assistant', content: '(interrupted before answering)' },
      { role: 'user', content: 'c' },
      { role: 'assistant', content: 'C' },
    ]);
  });

  it('skips turns with no user text', () => {
    const h = new ChatHistory(5);
    h.add({ user: '  ', assistant: 'x' });
    expect(h.length).toBe(0);
  });
});
