// Gapless playback of streamed PCM chunks with Web Audio. stop() silences
// everything at once, which is what makes barge-in feel instant.

import { int16BytesToFloat } from './pcm';

/** Small lead so the first chunks don't underrun while more arrive. */
const LEAD_S = 0.03;

export interface PlaybackCallbacks {
  onStarted(turnId: number): void;
  onFinished(turnId: number): void;
  /** Sound started or stopped coming out (hands-free ignores the mic meanwhile). */
  onPlaying?(playing: boolean): void;
}

export class PcmPlayer {
  private readonly ctx = new AudioContext({ latencyHint: 'interactive' });
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextTime = 0;
  private turnId = -1;
  private startedTurn = -1;
  private endOfStream = false;

  constructor(private readonly cb: PlaybackCallbacks) {}

  play(turnId: number, sampleRate: number, pcm: Uint8Array): void {
    if (turnId !== this.turnId) this.reset(turnId);
    const samples = int16BytesToFloat(pcm);
    if (samples.length === 0) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume();

    const buffer = this.ctx.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(samples, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.ctx.destination);

    const now = this.ctx.currentTime;
    if (this.nextTime < now + 0.005) this.nextTime = now + LEAD_S;
    src.start(this.nextTime);
    this.nextTime += buffer.duration;

    if (this.sources.size === 0) this.cb.onPlaying?.(true);
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      if (this.sources.size === 0) this.cb.onPlaying?.(false);
      this.maybeFinished();
    };

    if (this.startedTurn !== turnId) {
      this.startedTurn = turnId;
      this.cb.onStarted(turnId);
    }
  }

  /** No more chunks will come for this turn; report finished once drained. */
  end(turnId: number): void {
    if (turnId !== this.turnId) {
      // Nothing was ever played for this turn.
      this.cb.onFinished(turnId);
      return;
    }
    this.endOfStream = true;
    this.maybeFinished();
  }

  stop(): void {
    if (this.sources.size > 0) this.cb.onPlaying?.(false);
    for (const src of this.sources) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // already stopped
      }
      src.disconnect();
    }
    this.sources.clear();
    this.nextTime = 0;
    this.endOfStream = false;
    this.turnId = -1;
  }

  private reset(turnId: number): void {
    this.stop();
    this.turnId = turnId;
  }

  private maybeFinished(): void {
    if (this.endOfStream && this.sources.size === 0) {
      this.endOfStream = false;
      const id = this.turnId;
      this.turnId = -1;
      this.cb.onFinished(id);
    }
  }
}
