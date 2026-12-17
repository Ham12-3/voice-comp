// Microphone capture: getUserMedia -> AudioWorklet -> 16 kHz PCM frames.
// The mic is opened on hotkey down and closed on release, so the macOS mic
// indicator is only on while you talk.

import workletUrl from './mic-worklet.ts?worker&url';

export interface MicCallbacks {
  onFrame(pcm: ArrayBuffer): void;
  onLevel(level: number): void;
  onError(message: string): void;
}

export class MicCapture {
  private ctx: AudioContext | undefined;
  private moduleLoaded = false;
  private stream: MediaStream | undefined;
  private node: AudioWorkletNode | undefined;
  private source: MediaStreamAudioSourceNode | undefined;
  /** Bumps on every start/stop so a slow start can't outlive a stop. */
  private generation = 0;

  constructor(private readonly cb: MicCallbacks) {}

  async start(): Promise<void> {
    const gen = ++this.generation;
    try {
      const ctx = (this.ctx ??= new AudioContext({ latencyHint: 'interactive' }));
      if (ctx.state === 'suspended') await ctx.resume();
      if (!this.moduleLoaded) {
        await ctx.audioWorklet.addModule(workletUrl);
        this.moduleLoaded = true;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (gen !== this.generation) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'mic-processor');
      node.port.onmessage = (e: MessageEvent<{ pcm?: ArrayBuffer; level?: number }>) => {
        if (e.data.pcm) this.cb.onFrame(e.data.pcm);
        if (e.data.level !== undefined) this.cb.onLevel(e.data.level);
      };
      this.source.connect(node);
      this.node = node;
    } catch (err) {
      this.cb.onError(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
    }
  }

  /** Sends any partial frame, then releases the microphone. */
  stop(): void {
    this.generation++;
    const node = this.node;
    if (node) node.port.postMessage('flush');
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
    this.source = undefined;
    // Let the worklet answer the flush before detaching its port handler.
    if (node) {
      setTimeout(() => {
        node.port.onmessage = null;
        node.disconnect();
      }, 50);
    }
    this.node = undefined;
    this.cb.onLevel(0);
  }
}
