// API keys, encrypted with Electron safeStorage (macOS Keychain / Windows
// DPAPI) and kept in userData/secrets.json. Keys never go to a renderer:
// renderers can only set a key or ask whether one is set.

import { app, safeStorage } from 'electron';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SECRET_IDS, type SecretId, type SecretStatus } from '../shared/secrets';
import { createLogger } from './logger';

const log = createLogger('secrets');

/** Environment variables that work as a fallback in development. */
const ENV_NAMES: Record<SecretId, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  deepgram: 'DEEPGRAM_API_KEY',
  elevenlabs: 'ELEVENLABS_API_KEY',
};

type Stored = Partial<Record<SecretId, string>>; // base64 of encrypted bytes

const cache = new Map<SecretId, string>();
let loaded = false;

function filePath(): string {
  return join(app.getPath('userData'), 'secrets.json');
}

async function readStored(): Promise<Stored> {
  try {
    return JSON.parse(await readFile(filePath(), 'utf8')) as Stored;
  } catch {
    return {};
  }
}

async function writeStored(data: Stored): Promise<void> {
  const tmp = filePath() + '.tmp';
  await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await rename(tmp, filePath());
}

export async function loadSecrets(): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    log.warn('encryption not available; stored keys cannot be read');
    loaded = true;
    return;
  }
  const stored = await readStored();
  let reEncrypt = false;
  for (const id of SECRET_IDS) {
    const b64 = stored[id];
    if (!b64) continue;
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'));
      cache.set(id, result);
      reEncrypt ||= shouldReEncrypt;
    } catch (err) {
      log.warn('could not decrypt key', { id, err: String(err) });
    }
  }
  loaded = true;
  if (reEncrypt) await persist();
}

async function persist(): Promise<void> {
  const out: Stored = {};
  for (const [id, value] of cache) {
    out[id] = (await safeStorage.encryptStringAsync(value)).toString('base64');
  }
  await writeStored(out);
}

/** Stored key, else the environment variable, else undefined. */
export function getSecret(id: SecretId): string | undefined {
  if (!loaded) log.warn('getSecret before loadSecrets', { id });
  return cache.get(id) || process.env[ENV_NAMES[id]] || undefined;
}

export async function setSecret(id: SecretId, value: string): Promise<void> {
  const trimmed = value.trim();
  if (trimmed) cache.set(id, trimmed);
  else cache.delete(id);
  await persist();
  log.info(trimmed ? 'key saved' : 'key removed', { id });
}

export function secretStatus(): SecretStatus[] {
  return SECRET_IDS.map((id) => ({
    id,
    stored: cache.has(id),
    fromEnv: !cache.has(id) && Boolean(process.env[ENV_NAMES[id]]),
  }));
}
