// Lists voices for the panel's picker: ElevenLabs voices on your account,
// and the built-in voices of macOS (`say -v ?`) or Windows (SAPI).

import { execFile } from 'node:child_process';
import type { VoiceOption } from '../../shared/settings';
import { createLogger } from '../logger';

const log = createLogger('voices');

export async function listElevenLabsVoices(key: string): Promise<VoiceOption[]> {
  const res = await fetch('https://api.elevenlabs.io/v1/voices', {
    headers: { 'xi-api-key': key },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`ElevenLabs voices: HTTP ${res.status}`);
  const body = (await res.json()) as { voices?: Array<{ voice_id?: unknown; name?: unknown; category?: unknown }> };
  return (body.voices ?? [])
    .filter((v): v is { voice_id: string; name: string; category?: unknown } => typeof v.voice_id === 'string' && typeof v.name === 'string')
    .map((v) => ({ id: v.voice_id, name: typeof v.category === 'string' && v.category !== 'premade' ? `${v.name} (${v.category})` : v.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** `say -v ?` lines look like: "Samantha            en_US    # Hello! My name is Samantha." */
export function parseMacVoices(out: string): VoiceOption[] {
  const voices: VoiceOption[] = [];
  for (const line of out.split('\n')) {
    // Long names leave only one space before the language code.
    const m = /^(.+?)\s+([a-z]{2,3}[_-][A-Za-z0-9]+)\s+#/.exec(line);
    if (!m) continue;
    const name = m[1]!.trim();
    // English voices first is enough for this app's English prompts.
    if (!m[2]!.startsWith('en')) continue;
    voices.push({ id: name, name: `${name} (${m[2]})` });
  }
  return voices;
}

export async function listSystemVoices(): Promise<VoiceOption[]> {
  try {
    if (process.platform === 'darwin') {
      return parseMacVoices(await run('/usr/bin/say', ['-v', '?']));
    }
    if (process.platform === 'win32') {
      const ps =
        'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo.Name }';
      const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
      return out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ id: name, name }));
    }
  } catch (err) {
    log.warn('could not list system voices', { err: String(err) });
  }
  return [];
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
  );
}
