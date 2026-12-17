import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultConfig, type AppConfig } from '../src/main/config';
import { ConversationLog } from '../src/main/conversationLog';
import { applySettings, settingsFrom, SettingsStore } from '../src/main/settings';
import { parseMacVoices } from '../src/main/voice/voices';
import { SilentTts } from '../src/main/voice/tts/silent';
import { hotkeyName } from '../src/shared/settings';

const fresh = (): AppConfig => structuredClone(defaultConfig);

describe('settings', () => {
  it('reads the defaults', () => {
    expect(settingsFrom(fresh())).toMatchObject({
      mode: 'auto',
      guideModel: 'claude-haiku-5-5',
      doModel: 'claude-sonnet-5-5',
      muted: false,
      handsFree: false,
      hotkey: 'ctrl+alt',
      screenshotFormat: 'png',
    });
  });

  it('applies valid choices and ignores bad or unknown ones', () => {
    const c = fresh();
    const applied = applySettings(c, {
      mode: 'do',
      doModel: 'claude-haiku-5-5',
      hotkey: 'alt+shift',
      muted: true,
      guideModel: 'gpt-4',
      screenshotFormat: 'gif',
      handsFree: 'yes',
      elevenlabsVoiceId: '../../etc',
      systemVoice: 'Samantha; rm -rf',
      apiKey: 'sneaky',
    });
    expect(applied.sort()).toEqual(['doModel', 'hotkey', 'mode', 'muted']);
    expect(c.do.fast).toBe(true);
    expect(c.hotkey.preset).toBe('alt+shift');
    expect(c.llm.guideModel).toBe('claude-haiku-5-5');
    expect(c.tts.system.voice).toBe(defaultConfig.tts.system.voice);
  });

  it('accepts real voice names and ids', () => {
    const c = fresh();
    applySettings(c, { systemVoice: 'Microsoft Zira Desktop', elevenlabsVoiceId: 'JBFqnCBsd6RMkjVDRZzb' });
    expect(c.tts.system.voice).toBe('Microsoft Zira Desktop');
    expect(c.tts.elevenlabs.voiceId).toBe('JBFqnCBsd6RMkjVDRZzb');
  });

  it('ignores junk input', () => {
    expect(applySettings(fresh(), null)).toEqual([]);
    expect(applySettings(fresh(), 'mode=do')).toEqual([]);
  });

  describe('SettingsStore', () => {
    let dir = '';
    afterEach(async () => dir && rm(dir, { recursive: true, force: true }));

    it('saves changes and loads them next time', async () => {
      dir = await mkdtemp(join(tmpdir(), 'vb-settings-'));
      const file = join(dir, 'settings.json');
      const a = new SettingsStore(file, fresh());
      const changes: string[][] = [];
      a.onChange((k) => changes.push(k));
      a.set({ mode: 'guide', muted: true });
      a.set({ mode: 'nonsense' });
      await a.flushed();
      expect(changes).toEqual([['mode', 'muted']]);
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ mode: 'guide', muted: true });

      const c = fresh();
      await new SettingsStore(file, c).load();
      expect(c.mode.setting).toBe('guide');
      expect(c.tts.muted).toBe(true);
    });

    it('starts from defaults when the file is missing or broken', async () => {
      dir = await mkdtemp(join(tmpdir(), 'vb-settings-'));
      const c = fresh();
      await new SettingsStore(join(dir, 'missing.json'), c).load();
      expect(settingsFrom(c)).toEqual(settingsFrom(fresh()));
      const broken = join(dir, 'broken.json');
      await writeFile(broken, '{ not json');
      await new SettingsStore(broken, c).load();
      expect(settingsFrom(c)).toEqual(settingsFrom(fresh()));
    });
  });
});

describe('hotkey names', () => {
  it('uses each OS’s key names', () => {
    expect(hotkeyName('ctrl+alt', 'darwin')).toBe('Control + Option');
    expect(hotkeyName('ctrl+alt', 'win32')).toBe('Ctrl + Alt');
    expect(hotkeyName('ctrl+meta', 'win32')).toBe('Ctrl + Windows');
  });
});

describe('voices', () => {
  it('parses `say -v ?` and keeps English voices', () => {
    const out = [
      'Albert              en_US    # Hello! My name is Albert.',
      'Alice               it_IT    # Ciao! Mi chiamo Alice.',
      'Eddy (English (UK)) en_GB    # Hello! My name is Eddy.',
      '',
    ].join('\n');
    expect(parseMacVoices(out)).toEqual([
      { id: 'Albert', name: 'Albert (en_US)' },
      { id: 'Eddy (English (UK))', name: 'Eddy (English (UK)) (en_GB)' },
    ]);
  });

  it('mute shows each sentence with no audio, and stops at once', async () => {
    const tts = new SilentTts(1);
    const shown: string[] = [];
    let audio = 0;
    async function* two() {
      yield 'Hello there.';
      yield 'Second sentence.';
    }
    const ctrl = new AbortController();
    await tts.speak(two(), { signal: ctrl.signal, onAudio: () => audio++, onSentenceAudio: (s) => shown.push(s) });
    expect(shown).toEqual(['Hello there.', 'Second sentence.']);
    expect(audio).toBe(0);
  });
});

describe('ConversationLog', () => {
  it('keeps the newest entries first, capped, and clears', () => {
    const log = new ConversationLog(2);
    for (const user of ['one', 'two', 'three']) log.add({ ts: user, mode: 'chat', outcome: 'ok', user, reply: 'r' });
    log.add({ ts: 'x', mode: 'chat', outcome: 'ok', user: '  ', reply: 'ignored' });
    expect(log.list().map((e) => e.user)).toEqual(['three', 'two']);
    log.clear();
    expect(log.list()).toEqual([]);
  });
});
