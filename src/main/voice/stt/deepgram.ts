// Deepgram Flux streaming STT over a raw WebSocket.
// Protocol: wss://api.deepgram.com/v2/listen, binary PCM frames in, TurnInfo
// JSON out. On push-to-talk release we send ForceEndTurn so the transcript
// finalises at once instead of waiting for silence detection.

import WebSocket from 'ws';
import { config } from '../../config';
import { createLogger } from '../../logger';
import { FluxTranscript, type TurnInfo } from './fluxTranscript';
import type { SttCallbacks, SttClient, SttSession } from './types';

const log = createLogger('stt:deepgram');

export class DeepgramFluxClient implements SttClient {
  readonly name = 'deepgram-flux';

  constructor(private readonly getKey: () => string | undefined) {}

  start(cb: SttCallbacks): SttSession {
    const key = this.getKey();
    if (!key) throw new Error('No Deepgram API key. Add one in Voice Buddy settings.');
    return new FluxSession(key, cb);
  }
}

class FluxSession implements SttSession {
  private readonly ws: WebSocket;
  private readonly pending: Buffer[] = [];
  private readonly transcript = new FluxTranscript();
  private finishing: { resolve: (t: string) => void; timer: NodeJS.Timeout } | undefined;
  private closed = false;

  constructor(
    key: string,
    private readonly cb: SttCallbacks,
  ) {
    const c = config.stt.deepgram;
    const url = new URL(c.url);
    url.searchParams.set('model', c.model);
    url.searchParams.set('encoding', 'linear16');
    url.searchParams.set('sample_rate', String(c.sampleRate));

    this.ws = new WebSocket(url, { headers: { Authorization: `Token ${key}` } });
    this.ws.on('open', () => {
      for (const buf of this.pending.splice(0)) this.ws.send(buf);
      if (this.finishing) this.sendJson({ type: 'ForceEndTurn' });
    });
    this.ws.on('message', (data, isBinary) => {
      if (!isBinary) this.onMessage(data.toString());
    });
    this.ws.on('unexpected-response', (_req, res) => {
      this.fail(new Error(`Deepgram refused the connection (HTTP ${res.statusCode})`));
    });
    this.ws.on('error', (err) => this.fail(err));
    this.ws.on('close', () => {
      this.closed = true;
      this.resolveFinish();
    });
  }

  pushAudio(pcm: Buffer): void {
    if (this.closed) return;
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(pcm);
    else if (this.ws.readyState === WebSocket.CONNECTING) this.pending.push(pcm);
  }

  finish(): Promise<string> {
    return new Promise<string>((resolve) => {
      if (this.closed) return resolve(this.transcript.text);
      const timer = setTimeout(() => {
        log.warn('no EndOfTurn after ForceEndTurn; using what we have');
        this.resolveFinish();
      }, config.stt.deepgram.finalizeTimeoutMs);
      this.finishing = { resolve, timer };
      if (this.ws.readyState === WebSocket.OPEN) this.sendJson({ type: 'ForceEndTurn' });
    });
  }

  cancel(): void {
    this.finishing = undefined;
    this.close();
  }

  private onMessage(raw: string): void {
    let msg: { type?: string; description?: string; code?: string } & Partial<TurnInfo>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.type) {
      case 'TurnInfo': {
        this.transcript.apply(msg as TurnInfo);
        this.cb.onPartial(this.transcript.text);
        if (this.finishing && msg.event === 'EndOfTurn') this.resolveFinish();
        break;
      }
      case 'Error':
        this.fail(new Error(`Deepgram error ${msg.code ?? ''}: ${msg.description ?? raw}`));
        break;
      case 'Warning':
        log.warn('warning', { code: msg.code, description: msg.description });
        break;
      default:
        break;
    }
  }

  private resolveFinish(): void {
    const f = this.finishing;
    if (!f) return;
    this.finishing = undefined;
    clearTimeout(f.timer);
    f.resolve(this.transcript.text);
    this.close();
  }

  private fail(err: Error): void {
    if (this.closed) return;
    log.error('session failed', { err: err.message });
    this.cb.onError(err);
    this.resolveFinish();
    this.close();
  }

  private sendJson(obj: unknown): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.ws.readyState === WebSocket.OPEN) {
        this.sendJson({ type: 'CloseStream' });
        this.ws.close();
      } else {
        this.ws.terminate();
      }
    } catch {
      // ignore
    }
  }
}
