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
  /** Hands-free: one long session that finds where each turn starts and ends. */
  listen?(cb: ListenCallbacks): ListenSession;
}

export interface ListenCallbacks {
  /** You started talking. */
  onTurnStart(): void;
  /** The current turn's words so far. */
  onUpdate(text: string): void;
  /** You stopped talking; the turn's final words (may be empty for noise). */
  onTurnEnd(text: string): void;
  /** The connection failed or closed; err is undefined after close(). */
  onClosed(err?: Error): void;
}

export interface ListenSession {
  pushAudio(pcm: Buffer): void;
  close(): void;
}
