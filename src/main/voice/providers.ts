// Which speech provider to use right now. "auto" prefers the free on-device
// models once they are downloaded, so nothing is sent to a paid service.

import { config } from '../config';
import { getSecret } from '../secrets';
import type { ModelStore } from './local/models';
import type { ListenCallbacks, ListenSession, SttCallbacks, SttClient, SttSession } from './stt/types';

export interface ProviderState {
  /** Parakeet and Silero VAD are downloaded. */
  localStt: boolean;
  /** Kokoro is downloaded. */
  localVoice: boolean;
}

/** Keeps "is it downloaded" cached; refresh() after a download or removal. */
export class LocalAvailability {
  state: ProviderState = { localStt: false, localVoice: false };

  constructor(private readonly store: ModelStore) {}

  async refresh(): Promise<ProviderState> {
    const [p, v, k] = await Promise.all([this.store.installed('parakeet'), this.store.installed('vad'), this.store.installed('kokoro')]);
    this.state = { localStt: p && v, localVoice: k };
    return this.state;
  }
}

export function activeStt(local: ProviderState, hasDeepgram: boolean): 'parakeet' | 'deepgram' | 'none' {
  const p = config.stt.provider;
  if (p === 'parakeet') return 'parakeet';
  if (p === 'deepgram') return 'deepgram';
  if (local.localStt) return 'parakeet';
  return hasDeepgram ? 'deepgram' : 'none';
}

export function activeVoice(local: ProviderState, hasElevenLabs: boolean): 'kokoro' | 'elevenlabs' | 'system' | 'muted' {
  if (config.tts.muted) return 'muted';
  const p = config.tts.provider;
  if (p !== 'auto') return p;
  if (local.localVoice) return 'kokoro';
  return hasElevenLabs ? 'elevenlabs' : 'system';
}

/** One SttClient for the orchestrator and hands-free; picks per turn. */
export class SttRouter implements SttClient {
  constructor(
    private readonly local: LocalAvailability,
    private readonly parakeet: SttClient,
    private readonly deepgram: SttClient,
  ) {}

  get name(): string {
    return this.current().name;
  }

  start(cb: SttCallbacks): SttSession {
    return this.current().start(cb);
  }

  listen(cb: ListenCallbacks): ListenSession {
    const c = this.current();
    if (!c.listen) throw new Error(`${c.name} has no hands-free mode`);
    return c.listen(cb);
  }

  /** Why listening can't work right now, if it can't. */
  problem(): string | undefined {
    const which = activeStt(this.local.state, Boolean(getSecret('deepgram')));
    if (which === 'none') return 'Listening needs the free voice models (Settings) or a Deepgram key.';
    if (which === 'parakeet' && !this.local.state.localStt) return 'Download the free voice models in Settings first.';
    if (which === 'deepgram' && !getSecret('deepgram')) return 'Deepgram needs a key. Add one, or switch Listening to Parakeet.';
    return undefined;
  }

  private current(): SttClient {
    return activeStt(this.local.state, Boolean(getSecret('deepgram'))) === 'parakeet' ? this.parakeet : this.deepgram;
  }
}
