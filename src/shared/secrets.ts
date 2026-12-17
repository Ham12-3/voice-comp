export const SECRET_IDS = ['anthropic', 'deepgram', 'elevenlabs'] as const;
export type SecretId = (typeof SECRET_IDS)[number];

export interface SecretStatus {
  id: SecretId;
  /** Saved in the app's encrypted store. */
  stored: boolean;
  /** Not stored, but an environment variable provides it. */
  fromEnv: boolean;
}

export const SECRET_LABELS: Record<SecretId, { label: string; hint: string }> = {
  anthropic: {
    label: 'Claude (Anthropic)',
    hint: 'From the Claude Console. Optional in development if you ran `ant auth login`.',
  },
  deepgram: { label: 'Deepgram', hint: 'Speech-to-text (Flux).' },
  elevenlabs: {
    label: 'ElevenLabs',
    hint: 'Voice. Without it the buddy uses the computer’s built-in voice.',
  },
};

export function isSecretId(value: unknown): value is SecretId {
  return typeof value === 'string' && (SECRET_IDS as readonly string[]).includes(value);
}
