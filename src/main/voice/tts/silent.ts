// Mute: captions only. Each sentence "plays" for roughly the time it takes
// to read it, so captions and pointing still follow along, but no audio is
// made and nothing is sent to a voice provider.

import type { SpeakOptions, TtsClient } from './types';

export class SilentTts implements TtsClient {
  readonly name = 'muted';

  constructor(private readonly msPerWord = 160) {}

  async speak(sentences: AsyncIterable<string>, opts: SpeakOptions): Promise<void> {
    for await (const s of sentences) {
      if (opts.signal.aborted) return;
      opts.onSentenceAudio?.(s);
      const words = s.split(/\s+/).filter(Boolean).length;
      await sleep(Math.min(3000, words * this.msPerWord), opts.signal);
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
