// Free on-device speech models, as the panel sees them.

export type LocalModelId = 'parakeet' | 'kokoro' | 'vad';

export interface LocalModelStatus {
  id: LocalModelId;
  label: string;
  bytes: number;
  installed: boolean;
}

export interface LocalModelsView {
  models: LocalModelStatus[];
  totalBytes: number;
  allInstalled: boolean;
  /** Set while a download runs. */
  progress?: { id: LocalModelId; received: number; total: number; phase: 'downloading' | 'unpacking' };
  error?: string;
}

/** Kokoro v1.0 English voices, in the model's speaker-id order (0 to 27). */
export const KOKORO_VOICES: ReadonlyArray<{ id: string; name: string }> = [
  ['af_alloy', 'Alloy'],
  ['af_aoede', 'Aoede'],
  ['af_bella', 'Bella'],
  ['af_heart', 'Heart'],
  ['af_jessica', 'Jessica'],
  ['af_kore', 'Kore'],
  ['af_nicole', 'Nicole'],
  ['af_nova', 'Nova'],
  ['af_river', 'River'],
  ['af_sarah', 'Sarah'],
  ['af_sky', 'Sky'],
  ['am_adam', 'Adam'],
  ['am_echo', 'Echo'],
  ['am_eric', 'Eric'],
  ['am_fenrir', 'Fenrir'],
  ['am_liam', 'Liam'],
  ['am_michael', 'Michael'],
  ['am_onyx', 'Onyx'],
  ['am_puck', 'Puck'],
  ['am_santa', 'Santa'],
  ['bf_alice', 'Alice'],
  ['bf_emma', 'Emma'],
  ['bf_isabella', 'Isabella'],
  ['bf_lily', 'Lily'],
  ['bm_daniel', 'Daniel'],
  ['bm_fable', 'Fable'],
  ['bm_george', 'George'],
  ['bm_lewis', 'Lewis'],
].map(([id, name]) => {
  const accent = id!.startsWith('a') ? 'American' : 'British';
  const who = id![1] === 'f' ? 'female' : 'male';
  return { id: id!, name: `${name} (${accent} ${who})` };
});

export function kokoroSpeakerId(voice: string): number {
  const i = KOKORO_VOICES.findIndex((v) => v.id === voice);
  return i >= 0 ? i : 3; // af_heart
}
