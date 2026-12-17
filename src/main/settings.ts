// The choices you make in the panel and menu, saved to
// <userData>/settings.json and applied over the defaults in config.ts at
// startup. Everything from disk is validated; anything unknown is ignored.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AppConfig } from './config';
import { createLogger } from './logger';
import { KOKORO_VOICES } from '../shared/localModels';
import { HOTKEY_PRESETS, isUserSettingsKey, type UserSettings } from '../shared/settings';

const log = createLogger('settings');

/** The current choices, read from the live config. */
export function settingsFrom(c: AppConfig): UserSettings {
  return {
    mode: c.mode.setting,
    guideModel: c.llm.guideModel,
    doModel: c.do.fast ? 'claude-haiku-5-5' : 'claude-sonnet-5-5',
    voiceProvider: c.tts.provider,
    sttProvider: c.stt.provider,
    kokoroVoice: c.tts.kokoro.voice,
    elevenlabsVoiceId: c.tts.elevenlabs.voiceId,
    systemVoice: c.tts.system.voice,
    muted: c.tts.muted,
    handsFree: c.handsFree.enabled,
    hotkey: c.hotkey.preset,
    screenshotFormat: c.screen.format,
    screens: c.screen.allScreens ? 'all' : 'pointer',
  };
}

/** Writes valid choices into the live config. Returns the keys it applied. */
export function applySettings(c: AppConfig, input: unknown): Array<keyof UserSettings> {
  if (typeof input !== 'object' || input === null) return [];
  const applied: Array<keyof UserSettings> = [];
  for (const [key, value] of Object.entries(input)) {
    if (!isUserSettingsKey(key)) continue;
    if (applyOne(c, key, value)) applied.push(key);
  }
  return applied;
}

const MODELS = new Set(['claude-haiku-5-5', 'claude-sonnet-5-5']);

function applyOne(c: AppConfig, key: keyof UserSettings, v: unknown): boolean {
  const str = typeof v === 'string' ? v : undefined;
  switch (key) {
    case 'mode':
      if (str !== 'auto' && str !== 'guide' && str !== 'do') return false;
      c.mode.setting = str;
      return true;
    case 'guideModel':
      if (!str || !MODELS.has(str)) return false;
      c.llm.guideModel = str;
      return true;
    case 'doModel':
      if (!str || !MODELS.has(str)) return false;
      c.do.fast = str === 'claude-haiku-5-5';
      return true;
    case 'voiceProvider':
      if (str !== 'auto' && str !== 'kokoro' && str !== 'elevenlabs' && str !== 'system') return false;
      c.tts.provider = str;
      return true;
    case 'sttProvider':
      if (str !== 'auto' && str !== 'parakeet' && str !== 'deepgram') return false;
      c.stt.provider = str;
      return true;
    case 'kokoroVoice':
      if (!str || !KOKORO_VOICES.some((v) => v.id === str)) return false;
      c.tts.kokoro.voice = str;
      return true;
    case 'elevenlabsVoiceId':
      // ElevenLabs voice ids are short alphanumeric strings.
      if (!str || !/^[A-Za-z0-9]{8,40}$/.test(str)) return false;
      c.tts.elevenlabs.voiceId = str;
      return true;
    case 'systemVoice':
      // Empty means the system default. Names are plain words, spaces and brackets.
      if (str === undefined || str.length > 80 || !/^[\p{L}\p{N} ()._'-]*$/u.test(str)) return false;
      c.tts.system.voice = str;
      return true;
    case 'muted':
      if (typeof v !== 'boolean') return false;
      c.tts.muted = v;
      return true;
    case 'handsFree':
      if (typeof v !== 'boolean') return false;
      c.handsFree.enabled = v;
      return true;
    case 'hotkey':
      if (!str || !(str in HOTKEY_PRESETS)) return false;
      c.hotkey.preset = str as AppConfig['hotkey']['preset'];
      return true;
    case 'screenshotFormat':
      if (str !== 'png' && str !== 'jpeg') return false;
      c.screen.format = str;
      return true;
    case 'screens':
      if (str !== 'all' && str !== 'pointer') return false;
      c.screen.allScreens = str === 'all';
      return true;
  }
}

/** Loads and saves settings.json; tells listeners when something changes. */
export class SettingsStore {
  private saving: Promise<void> = Promise.resolve();
  private readonly listeners: Array<(changed: Array<keyof UserSettings>) => void> = [];

  constructor(
    private readonly file: string,
    private readonly config: AppConfig,
  ) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as unknown;
      const applied = applySettings(this.config, raw);
      log.info('loaded', { applied });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('could not read settings', { err: String(err) });
    }
  }

  get(): UserSettings {
    return settingsFrom(this.config);
  }

  /** Applies a change from the panel or menu, saves it and notifies. */
  set(change: unknown): UserSettings {
    const applied = applySettings(this.config, change);
    if (applied.length) {
      this.save();
      for (const l of this.listeners) l(applied);
    }
    return this.get();
  }

  onChange(listener: (changed: Array<keyof UserSettings>) => void): void {
    this.listeners.push(listener);
  }

  private save(): void {
    const json = JSON.stringify(this.get(), null, 2);
    this.saving = this.saving.then(async () => {
      try {
        await mkdir(dirname(this.file), { recursive: true });
        // Write then rename, so a crash never leaves half a file.
        await writeFile(`${this.file}.tmp`, json);
        await rename(`${this.file}.tmp`, this.file);
      } catch (err) {
        log.warn('could not save settings', { err: String(err) });
      }
    });
  }

  /** For tests and shutdown: resolves once pending writes are done. */
  flushed(): Promise<void> {
    return this.saving;
  }
}
