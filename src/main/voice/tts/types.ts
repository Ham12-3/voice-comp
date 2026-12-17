// Text-to-speech provider interface.

export interface PcmOut {
  sampleRate: number;
  /** Mono signed 16-bit little-endian, always an even number of bytes. */
  pcm: Buffer;
}

export interface SpeakOptions {
  signal: AbortSignal;
  onAudio(chunk: PcmOut): void;
  /** Called when a sentence's first audio arrives (for "what was spoken"). */
  onSentenceAudio?(sentence: string): void;
}

export interface TtsClient {
  readonly name: string;
  /** Optional warm-up, called on hotkey down so the first sentence is fast. */
  prepare?(): void;
  /**
   * Speak sentences as they arrive. Resolves when all audio has been
   * delivered to onAudio (or the signal aborts).
   */
  speak(sentences: AsyncIterable<string>, opts: SpeakOptions): Promise<void>;
}
