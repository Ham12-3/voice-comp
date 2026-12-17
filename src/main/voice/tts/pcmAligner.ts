/**
 * Keeps 16-bit PCM chunks sample-aligned: a network chunk can end halfway
 * through a sample, so carry the odd byte into the next chunk.
 */
export class PcmAligner {
  private carry: Buffer | undefined;

  push(chunk: Buffer): Buffer {
    const data = this.carry ? Buffer.concat([this.carry, chunk]) : chunk;
    const even = data.length - (data.length % 2);
    this.carry = even < data.length ? data.subarray(even) : undefined;
    return data.subarray(0, even);
  }
}
