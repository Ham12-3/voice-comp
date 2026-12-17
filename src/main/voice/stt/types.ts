// Speech-to-text provider interface. One session per push-to-talk press.

export interface SttCallbacks {
  /** Running transcript of everything heard so far in this session. */
  onPartial(text: string): void;
  onError(error: Error): void;
}

export interface SttSession {
  /** 16 kHz mono 16-bit PCM. Buffered until the connection is ready. */
  pushAudio(pcm: Buffer): void;
  /** Stop listening and resolve with the final transcript. */
  finish(): Promise<string>;
  /** Drop everything without waiting. */
  cancel(): void;
}

export interface SttClient {
  readonly name: string;
  /** Throws if the provider is not configured (for example, no API key). */
  start(cb: SttCallbacks): SttSession;
}
