// Deepgram Flux streaming STT over a raw WebSocket.
// Protocol: wss://api.deepgram.com/v2/listen, binary PCM frames in, TurnInfo
// JSON out. On push-to-talk release we send ForceEndTurn so the transcript
// finalises at once instead of waiting for silence detection.

import WebSocket from 'ws';
import { config } from '../../config';
import { createLogger } from '../../logger';
import { FluxTranscript, type TurnInfo } from './fluxTranscript';
import type { ListenCallbacks, ListenSession, SttCallbacks, SttClient, SttSession } from './types';

const log = createLogger('stt:deepgram');

export class DeepgramFluxClient implements SttClient {
  readonly name = 'deepgram-flux';

  constructor(private readonly getKey: () => string | undefined) {}

  start(cb: SttCallbacks): SttSession {
    const key = this.getKey();
    if (!key) throw new Error('No Deepgram API key. Add one in Voice Buddy settings.');
    return new FluxSession(key, cb);
  }

  listen(cb: ListenCallbacks): ListenSession {
    const key = this.getKey();
    if (!key) throw new Error('No Deepgram API key. Add one in Voice Buddy settings.');
    return new FluxListenSession(key, cb);
  }
}

function fluxUrl(extra: Record<string, string> = {}): URL {
  const c = config.stt.deepgram;
  const url = new URL(c.url);
  url.searchParams.set('model', c.model);
  url.searchParams.set('encoding', 'linear16');
  url.searchParams.set('sample_rate', String(c.sampleRate));
  for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
  return url;
}

/**
 * Hands-free: Flux's own turn detection decides when you start and stop
 * talking (StartOfTurn / EndOfTurn), so no hotkey is needed.
 */
class FluxListenSession implements ListenSession {
  private readonly ws: WebSocket;
  private readonly pending: Buffer[] = [];
  private turn = -1;
  private closed = false;

  constructor(
    key: string,
    private readonly cb: ListenCallbacks,
  ) {
    const h = config.handsFree;
    this.ws = new WebSocket(
      fluxUrl({ eot_threshold: String(h.eotThreshold), eot_timeout_ms: String(h.eotTimeoutMs) }),
      { headers: { Authorization: `Token ${key}` } },
    );
    this.ws.on('open', () => {
      for (const buf of this.pending.splice(0)) this.ws.send(buf);
    });
    this.ws.on('message', (data, isBinary) => {
      if (!isBinary) this.onMessage(data.toString());
    });
    this.ws.on('unexpected-response', (_req, res) => this.end(new Error(`Deepgram refused the connection (HTTP ${res.statusCode})`)));
    this.ws.on('error', (err) => this.end(err));
    this.ws.on('close', (code) => this.end(this.closed ? undefined : new Error(`Deepgram closed the connection (${code})`)));
  }

  pushAudio(pcm: Buffer): void {
    if (this.closed) return;
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(pcm);
    else if (this.ws.readyState === WebSocket.CONNECTING && this.pending.length < 50) this.pending.push(pcm);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'CloseStream' }));
        this.ws.close();
      } else this.ws.terminate();
    } catch {
      // ignore
    }
    this.cb.onClosed();
  }

  private onMessage(raw: string): void {
    let msg: { type?: string; description?: string; code?: string } & Partial<TurnInfo>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === 'Error') return this.end(new Error(`Deepgram error ${msg.code ?? ''}: ${msg.description ?? raw}`));
    if (msg.type !== 'TurnInfo') return;
    const index = msg.turn_index ?? 0;
    const text = (msg.transcript ?? '').trim();
    if (msg.event === 'EndOfTurn') {
      if (this.turn !== index) this.cb.onTurnStart(); // a turn too short to see start
      this.turn = -1;
      this.cb.onTurnEnd(text);
      return;
    }
    if (this.turn !== index && (msg.event === 'StartOfTurn' || text)) {
      this.turn = index;
      this.cb.onTurnStart();
    }
    if (text) this.cb.onUpdate(text);
  }

  private end(err?: Error): void {
    if (this.closed) return;
    this.closed = true;
    if (err) log.error('listen session ended', { err: err.message });
    try {
      this.ws.terminate();
    } catch {
      // ignore
    }
    this.cb.onClosed(err);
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
    this.ws = new WebSocket(fluxUrl(), { headers: { Authorization: `Token ${key}` } });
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
