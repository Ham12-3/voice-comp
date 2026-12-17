// ElevenLabs Flash v2.5 over the stream-input WebSocket.
// One socket per reply. prepare() opens it on hotkey down, so the handshake
// is done by the time the first sentence is ready.

import WebSocket from 'ws';
import { config } from '../../config';
import { createLogger } from '../../logger';
import { PcmAligner } from './pcmAligner';
import type { SpeakOptions, TtsClient } from './types';

const log = createLogger('tts:elevenlabs');

interface Alignment {
  chars?: string[];
}

interface ServerMessage {
  audio?: string | null;
  alignment?: Alignment | null;
  normalizedAlignment?: Alignment | null;
  isFinal?: boolean | null;
  error?: string;
  message?: string;
}

export class ElevenLabsTts implements TtsClient {
  readonly name = 'elevenlabs';
  private warm: WebSocket | undefined;

  constructor(private readonly getKey: () => string | undefined) {}

  prepare(): void {
    if (this.warm && this.warm.readyState <= WebSocket.OPEN) return;
    try {
      this.warm = this.open();
    } catch (err) {
      log.warn('prepare failed', { err: String(err) });
    }
  }

  async speak(sentences: AsyncIterable<string>, opts: SpeakOptions): Promise<void> {
    const ws = this.takeSocket();
    const rate = sampleRateOf(config.tts.elevenlabs.outputFormat);
    const aligner = new PcmAligner();
    // For "what was spoken": a sentence counts once audio reaches its first
    // character, judged by the character alignment ElevenLabs returns.
    const sent: Array<{ text: string; startChar: number }> = [];
    let sentChars = 0;
    let voicedChars = 0;

    const done = new Promise<void>((resolve, reject) => {
      ws.on('message', (data) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(data.toString()) as ServerMessage;
        } catch {
          return;
        }
        if (msg.audio) {
          const pcm = aligner.push(Buffer.from(msg.audio, 'base64'));
          voicedChars += msg.alignment?.chars?.length ?? 0;
          while (sent[0] && (voicedChars > sent[0].startChar || !msg.alignment)) {
            opts.onSentenceAudio?.(sent.shift()!.text);
            if (!msg.alignment) break;
          }
          if (pcm.length > 0) opts.onAudio({ sampleRate: rate, pcm });
        }
        if (msg.error || msg.message) log.warn('server message', msg);
        if (msg.isFinal) resolve();
      });
      ws.on('close', (code, reason) => {
        if (code === 1000 || opts.signal.aborted) resolve();
        else reject(new Error(`ElevenLabs closed (${code}) ${reason.toString()}`));
      });
      ws.on('error', reject);
      ws.on('unexpected-response', (_req, res) =>
        reject(new Error(`ElevenLabs refused the connection (HTTP ${res.statusCode})`)),
      );
    });
    done.catch(() => undefined); // handled below

    const abort = () => ws.terminate();
    opts.signal.addEventListener('abort', abort, { once: true });

    try {
      await waitOpen(ws, opts.signal);
      for await (const sentence of sentences) {
        if (opts.signal.aborted) break;
        const text = sentence + ' ';
        sent.push({ text: sentence, startChar: sentChars });
        sentChars += text.length;
        // flush: generate now rather than waiting to batch more text.
        ws.send(JSON.stringify({ text, flush: true }));
      }
      if (!opts.signal.aborted && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ text: '' }));
      }
      await done;
    } finally {
      opts.signal.removeEventListener('abort', abort);
      if (ws.readyState === WebSocket.OPEN) ws.close();
    }
  }

  private takeSocket(): WebSocket {
    const warm = this.warm;
    this.warm = undefined;
    if (warm && warm.readyState <= WebSocket.OPEN) return warm;
    return this.open();
  }

  private open(): WebSocket {
    const key = this.getKey();
    if (!key) throw new Error('No ElevenLabs API key.');
    const c = config.tts.elevenlabs;
    const url = new URL(`wss://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(c.voiceId)}/stream-input`);
    url.searchParams.set('model_id', c.modelId);
    url.searchParams.set('output_format', c.outputFormat);
    url.searchParams.set('inactivity_timeout', String(c.inactivityTimeoutS));

    const ws = new WebSocket(url, { headers: { 'xi-api-key': key } });
    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          text: ' ',
          voice_settings: { stability: 0.5, similarity_boost: 0.75, speed: 1 },
          // Small first chunk so audio starts as early as possible.
          generation_config: { chunk_length_schedule: [50, 90, 120, 160] },
        }),
      );
    });
    // Avoid unhandled 'error' crashes on a socket nobody is listening to yet.
    ws.on('error', (err) => log.debug('socket error', { err: err.message }));
    return ws;
  }
}

function waitOpen(ws: WebSocket, signal: AbortSignal): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onOpen = () => cleanup(resolve);
    const onFail = () => cleanup(() => reject(new Error('ElevenLabs connection failed')));
    const cleanup = (fn: () => void) => {
      ws.off('open', onOpen);
      ws.off('close', onFail);
      signal.removeEventListener('abort', onFail);
      fn();
    };
    ws.once('open', onOpen);
    ws.once('close', onFail);
    signal.addEventListener('abort', onFail, { once: true });
  });
}

function sampleRateOf(format: string): number {
  const m = /^pcm_(\d+)$/.exec(format);
  return m ? Number(m[1]) : 24000;
}
