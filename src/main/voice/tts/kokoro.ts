// The voice, with Kokoro 82M on this computer (sherpa-onnx). Each sentence
// is made in one go (about 0.5 s for a 2.5 s sentence on the dev Mac) and
// sent to the speaker while the next one is made. To start talking sooner,
// a long first sentence is split at its first natural pause.

import { config } from '../../config';
import { createLogger } from '../../logger';
import { kokoroSpeakerId } from '../../../shared/localModels';
import { floatToPcm16, type LocalEngines } from '../local/engines';
import { prepareForKokoro } from './kokoroText';
import type { SpeakOptions, TtsClient } from './types';

const log = createLogger('kokoro');

export class KokoroTts implements TtsClient {
  readonly name = 'kokoro';
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly engines: LocalEngines) {}

  /** Loads the model ahead of the first answer. */
  prepare(): void {
    this.engines.getLexicon().catch(() => undefined);
    this.engines.getTts().catch((err: unknown) => log.warn('could not load Kokoro', { err: String(err) }));
  }

  async speak(sentences: AsyncIterable<string>, opts: SpeakOptions): Promise<void> {
    const [tts, lexicon] = await Promise.all([this.engines.getTts(), this.engines.getLexicon()]);
    const known = (w: string) => lexicon.has(w);
    const sid = kokoroSpeakerId(config.tts.kokoro.voice);
    let first = true;
    for await (const sentence of sentences) {
      if (opts.signal.aborted) return;
      const pieces = first ? splitFirst(sentence) : [sentence];
      first = false;
      for (const text of pieces) {
        if (opts.signal.aborted) return;
        // One generation at a time: the engine is shared between answers.
        const run = this.queue.then(() =>
          tts.generateAsync({
            text: prepareForKokoro(text, known),
            sid,
            speed: config.tts.kokoro.speed,
            enableExternalBuffer: false,
            onProgress: () => (opts.signal.aborted ? 0 : 1),
          }),
        );
        this.queue = run.catch(() => undefined);
        const audio = await run;
        if (opts.signal.aborted) return;
        if (!audio.samples.length) continue;
        // Captions and pointing follow the whole sentence, once.
        if (text === pieces[0]) opts.onSentenceAudio?.(sentence);
        opts.onAudio({ sampleRate: audio.sampleRate, pcm: floatToPcm16(audio.samples) });
      }
    }
  }
}

/**
 * Splits a long first sentence at its first pause (comma, colon, semicolon
 * or dash) after at least two words, so the first sound comes sooner.
 * Short sentences, or ones with no pause in the first ten words, stay whole.
 */
export function splitFirst(sentence: string, minWords = 2, maxWords = 10, keepWholeUnder = 7): string[] {
  const words = sentence.trim().split(/\s+/);
  if (words.length < keepWholeUnder) return [sentence];
  for (let i = minWords - 1; i < Math.min(words.length - 2, maxWords); i++) {
    if (/[,;:]$|^[-–—]$/.test(words[i]!)) {
      return [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')];
    }
  }
  return [sentence];
}
