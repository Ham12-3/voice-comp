// Builds what the panel's Settings section shows: your choices plus the
// models and voices to pick from. Voice lists are fetched once and cached.

import type { SettingsView, VoiceOption } from '../shared/settings';
import { createLogger } from './logger';
import { getSecret } from './secrets';
import type { SettingsStore } from './settings';
import { listElevenLabsVoices, listSystemVoices } from './voice/voices';

const log = createLogger('settings-view');

const MODELS: VoiceOption[] = [
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5 (fastest)' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5 (more accurate)' },
];

export class SettingsViewBuilder {
  private eleven: { key: string; voices: VoiceOption[] } | undefined;
  private elevenError: string | undefined;
  private system: Promise<VoiceOption[]> | undefined;

  constructor(private readonly store: SettingsStore) {}

  async build(): Promise<SettingsView> {
    const key = getSecret('elevenlabs');
    let note: string | undefined;
    let elevenlabsVoices: VoiceOption[] = [];
    if (key) {
      if (this.eleven?.key !== key) await this.loadEleven(key);
      elevenlabsVoices = this.eleven?.key === key ? this.eleven.voices : [];
      if (this.elevenError) note = this.elevenError;
    }
    this.system ??= listSystemVoices();
    const systemVoices = await this.system;
    const settings = this.store.get();
    // Keep the chosen ElevenLabs voice listed even if the list failed to load.
    if (key && !elevenlabsVoices.some((v) => v.id === settings.elevenlabsVoiceId)) {
      elevenlabsVoices = [{ id: settings.elevenlabsVoiceId, name: 'Current voice' }, ...elevenlabsVoices];
    }
    return {
      settings,
      models: MODELS,
      elevenlabsVoices,
      systemVoices,
      hasElevenLabsKey: Boolean(key),
      ...(note ? { voiceNote: note } : {}),
    };
  }

  private async loadEleven(key: string): Promise<void> {
    try {
      this.eleven = { key, voices: await listElevenLabsVoices(key) };
      this.elevenError = undefined;
    } catch (err) {
      log.warn('could not list ElevenLabs voices', { err: String(err) });
      this.elevenError = 'Could not load your ElevenLabs voices. Check the key.';
    }
  }
}
