// Settings shared by main and the panel: the saved choices, the push-to-talk
// key presets and the options the panel offers.

export interface UserSettings {
  mode: 'auto' | 'guide' | 'do';
  guideModel: string;
  doModel: string;
  /** auto: the free on-device voice if downloaded, else ElevenLabs if there is a key, else built-in. */
  voiceProvider: 'auto' | 'kokoro' | 'elevenlabs' | 'system';
  /** auto: Parakeet if downloaded, else Deepgram. */
  sttProvider: 'auto' | 'parakeet' | 'deepgram';
  kokoroVoice: string;
  elevenlabsVoiceId: string;
  /** Built-in voice name; empty for the system default. */
  systemVoice: string;
  /** Captions only, no voice. */
  muted: boolean;
  handsFree: boolean;
  hotkey: HotkeyPreset;
  screenshotFormat: 'png' | 'jpeg';
  /** Guide mode sees every screen, or only the one with the pointer. */
  screens: 'all' | 'pointer';
}

const KEYS: ReadonlyArray<keyof UserSettings> = [
  'mode',
  'guideModel',
  'doModel',
  'voiceProvider',
  'sttProvider',
  'kokoroVoice',
  'elevenlabsVoiceId',
  'systemVoice',
  'muted',
  'handsFree',
  'hotkey',
  'screenshotFormat',
  'screens',
];

export function isUserSettingsKey(k: string): k is keyof UserSettings {
  return (KEYS as readonly string[]).includes(k);
}

export type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta';
export type HotkeyPreset = 'ctrl+alt' | 'ctrl+shift' | 'alt+shift' | 'ctrl+meta';

/** Two modifiers held together. Names for macOS / Windows. */
export const HOTKEY_PRESETS: Record<HotkeyPreset, { keys: [Modifier, Modifier]; mac: string; win: string }> = {
  'ctrl+alt': { keys: ['ctrl', 'alt'], mac: 'Control + Option', win: 'Ctrl + Alt' },
  'ctrl+shift': { keys: ['ctrl', 'shift'], mac: 'Control + Shift', win: 'Ctrl + Shift' },
  'alt+shift': { keys: ['alt', 'shift'], mac: 'Option + Shift', win: 'Alt + Shift' },
  'ctrl+meta': { keys: ['ctrl', 'meta'], mac: 'Control + Command', win: 'Ctrl + Windows' },
};

export function hotkeyName(preset: HotkeyPreset, platform: string): string {
  const p = HOTKEY_PRESETS[preset];
  return platform === 'darwin' ? p.mac : p.win;
}

export interface VoiceOption {
  id: string;
  name: string;
}

/** What the panel needs to draw the settings section. */
export interface SettingsView {
  settings: UserSettings;
  models: VoiceOption[];
  kokoroVoices: VoiceOption[];
  elevenlabsVoices: VoiceOption[];
  systemVoices: VoiceOption[];
  hasElevenLabsKey: boolean;
  hasDeepgramKey: boolean;
  /** The free on-device models are downloaded. */
  localInstalled: boolean;
  /** What auto actually uses right now, for the panel's labels. */
  activeStt: 'parakeet' | 'deepgram' | 'none';
  activeVoice: 'kokoro' | 'elevenlabs' | 'system' | 'muted';
  /** Why a voice list is empty, if it is. */
  voiceNote?: string;
}
