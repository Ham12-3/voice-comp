// Minimal WAV reader for 16-bit PCM files (unit tested).

export interface WavPcm {
  sampleRate: number;
  channels: number;
  pcm: Buffer;
}

export function parseWav(buf: Buffer): WavPcm {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a WAV file');
  }
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      const format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
      if (format !== 1 || bits !== 16) throw new Error(`Unsupported WAV format ${format}/${bits}-bit`);
    } else if (id === 'data') {
      if (!sampleRate) throw new Error('WAV data before fmt');
      const end = Math.min(buf.length, body + size);
      return { sampleRate, channels, pcm: buf.subarray(body, end - ((end - body) % 2)) };
    }
    offset = body + size + (size % 2);
  }
  throw new Error('WAV has no data chunk');
}
