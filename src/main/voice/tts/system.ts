// Offline TTS for development: macOS `say` renders each sentence to a WAV
// file, which we send as PCM like any other provider. Windows SAPI arrives
// with the Windows milestone (M6).

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../../config';
import type { SpeakOptions, TtsClient } from './types';
import { parseWav } from './wav';

export class SystemTts implements TtsClient {
  readonly name = 'system';

  async speak(sentences: AsyncIterable<string>, opts: SpeakOptions): Promise<void> {
    if (process.platform !== 'darwin') {
      throw new Error('The built-in voice only works on macOS for now. Add an ElevenLabs key.');
    }
    const dir = await mkdtemp(join(tmpdir(), 'voice-buddy-'));
    try {
      let n = 0;
      // Render the next sentence while the current one plays.
      const iterator = sentences[Symbol.asyncIterator]();
      const renderNext = async (): Promise<{ text: string; wav: Buffer | undefined } | undefined> => {
        const next = await iterator.next();
        if (next.done || opts.signal.aborted) return undefined;
        const file = join(dir, `s${n++}.wav`);
        return { text: next.value, wav: await say(next.value, file, opts.signal) };
      };
      let current = renderNext();
      for (;;) {
        const item = await current;
        if (!item || opts.signal.aborted) break;
        current = renderNext();
        if (!item.wav) continue;
        const { sampleRate, pcm } = parseWav(item.wav);
        opts.onSentenceAudio?.(item.text);
        opts.onAudio({ sampleRate, pcm });
      }
      await current.catch(() => undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

function say(text: string, file: string, signal: AbortSignal): Promise<Buffer | undefined> {
  const args = [
    '--file-format=WAVE',
    `--data-format=LEI16@${config.tts.system.sampleRate}`,
    '-o',
    file,
  ];
  if (config.tts.system.voice) args.push('-v', config.tts.system.voice);
  // `--` so a sentence starting with "-" is never read as an option.
  args.push('--', text);
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/say', args, { signal }, async (err) => {
      if (signal.aborted) return resolve(undefined);
      if (err) return reject(err);
      try {
        resolve(await readFile(file));
      } catch (e) {
        reject(e);
      }
    });
  });
}
