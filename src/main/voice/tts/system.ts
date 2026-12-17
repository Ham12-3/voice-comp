// Offline TTS: macOS `say`, or Windows SAPI through PowerShell, renders each
// sentence to a WAV file, which we send as PCM like any other provider.
// Slower to start than ElevenLabs (about half a second on macOS, more on
// Windows), so it is the fallback when there is no ElevenLabs key.

import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../../config';
import type { SpeakOptions, TtsClient } from './types';
import { parseWav } from './wav';

export class SystemTts implements TtsClient {
  readonly name = 'system';

  async speak(sentences: AsyncIterable<string>, opts: SpeakOptions): Promise<void> {
    if (process.platform !== 'darwin' && process.platform !== 'win32') {
      throw new Error('The built-in voice works on macOS and Windows. Add an ElevenLabs key.');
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
        const fmt = { sampleRate: config.tts.system.sampleRate, voice: config.tts.system.voice };
        return { text: next.value, wav: await renderSpeech(next.value, file, fmt, opts.signal) };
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

export interface SpeechFormat {
  sampleRate: number;
  /** Empty for the system default. */
  voice: string;
}

/** Renders text to a 16-bit mono WAV with the built-in voice. */
export function renderSpeech(text: string, file: string, fmt: SpeechFormat, signal: AbortSignal): Promise<Buffer | undefined> {
  return process.platform === 'win32' ? sapi(text, file, fmt, signal) : macSay(text, file, fmt, signal);
}

/**
 * Windows: System.Speech writes a 16-bit mono WAV. The text goes in on stdin
 * and the voice and file through the environment, so nothing is ever parsed
 * as PowerShell code.
 */
const SAPI_SCRIPT = [
  'Add-Type -AssemblyName System.Speech',
  '[Console]::InputEncoding = [Text.Encoding]::UTF8',
  '$text = [Console]::In.ReadToEnd()',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  'if ($env:VB_VOICE) { $s.SelectVoice($env:VB_VOICE) }',
  '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo([int]$env:VB_RATE, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
  '$s.SetOutputToWaveFile($env:VB_OUT, $fmt)',
  '$s.Speak($text)',
  '$s.Dispose()',
].join('; ');

const SAPI_ENCODED = Buffer.from(SAPI_SCRIPT, 'utf16le').toString('base64');

function sapi(text: string, file: string, fmt: SpeechFormat, signal: AbortSignal): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', SAPI_ENCODED], {
      signal,
      windowsHide: true,
      env: {
        ...process.env,
        VB_OUT: file,
        VB_VOICE: fmt.voice,
        VB_RATE: String(fmt.sampleRate),
      },
    });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err) => (signal.aborted ? resolve(undefined) : reject(err)));
    child.on('close', async (code) => {
      if (signal.aborted) return resolve(undefined);
      if (code !== 0) return reject(new Error(`Windows voice failed (${code}): ${stderr.trim().slice(0, 200)}`));
      try {
        resolve(await readFile(file));
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.end(text, 'utf8');
  });
}

function macSay(text: string, file: string, fmt: SpeechFormat, signal: AbortSignal): Promise<Buffer | undefined> {
  const args = ['--file-format=WAVE', `--data-format=LEI16@${fmt.sampleRate}`, '-o', file];
  if (fmt.voice) args.push('-v', fmt.voice);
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
