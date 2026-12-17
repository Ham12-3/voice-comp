// The Settings and History sections of the panel.

import type { HistoryEntry } from '../../shared/ipc';
import { HOTKEY_PRESETS, hotkeyName, type HotkeyPreset, type SettingsView, type UserSettings } from '../../shared/settings';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function options(select: HTMLSelectElement, items: Array<{ value: string; label: string }>, value: string): void {
  select.replaceChildren(
    ...items.map((i) => {
      const o = document.createElement('option');
      o.value = i.value;
      o.textContent = i.label;
      return o;
    }),
  );
  select.value = value;
}

/** One select for both voice kinds: "el:<id>" or "sys:<name>". */
function voiceValue(s: UserSettings, hasKey: boolean): string {
  const eleven = s.voiceProvider === 'elevenlabs' || (s.voiceProvider === 'auto' && hasKey);
  return eleven ? `el:${s.elevenlabsVoiceId}` : `sys:${s.systemVoice}`;
}

export function mountSettings(): void {
  const api = window.buddy;
  const mode = $<HTMLSelectElement>('set-mode');
  const guideModel = $<HTMLSelectElement>('set-guide-model');
  const doModel = $<HTMLSelectElement>('set-do-model');
  const voice = $<HTMLSelectElement>('set-voice');
  const voiceNote = $<HTMLElement>('voice-note');
  const hotkey = $<HTMLSelectElement>('set-hotkey');
  const format = $<HTMLSelectElement>('set-format');
  const handsFree = $<HTMLInputElement>('set-hands-free');
  const muted = $<HTMLInputElement>('set-muted');
  const hotkeyNameEl = $<HTMLElement>('hotkey-name');

  const render = (v: SettingsView) => {
    const s = v.settings;
    mode.value = s.mode;
    const models = v.models.map((m) => ({ value: m.id, label: m.name }));
    options(guideModel, models, s.guideModel);
    options(doModel, models, s.doModel);
    const voices = [
      ...v.elevenlabsVoices.map((x) => ({ value: `el:${x.id}`, label: `ElevenLabs: ${x.name}` })),
      { value: 'sys:', label: 'Built-in: system default' },
      ...v.systemVoices.map((x) => ({ value: `sys:${x.id}`, label: `Built-in: ${x.name}` })),
    ];
    options(voice, voices, voiceValue(s, v.hasElevenLabsKey));
    voiceNote.hidden = !v.voiceNote;
    voiceNote.textContent = v.voiceNote ?? '';
    options(
      hotkey,
      (Object.keys(HOTKEY_PRESETS) as HotkeyPreset[]).map((p) => ({ value: p, label: hotkeyName(p, api.platform) })),
      s.hotkey,
    );
    format.value = s.screenshotFormat;
    handsFree.checked = s.handsFree;
    muted.checked = s.muted;
    const [a, b] = hotkeyName(s.hotkey, api.platform).split(' + ');
    const kbd = (t: string) => Object.assign(document.createElement('kbd'), { textContent: t });
    hotkeyNameEl.replaceChildren(
      s.handsFree ? 'Hands-free: just talk. ' : 'Hold ',
      ...(s.handsFree ? ['Press ', kbd(a!), ' + ', kbd(b!), ' to interrupt'] : [kbd(a!), ' + ', kbd(b!), ' and talk']),
    );
  };

  const refresh = async () => render(await api.settings.get());
  const set = async (change: Partial<UserSettings>) => render(await api.settings.set(change));

  mode.addEventListener('change', () => void set({ mode: mode.value as UserSettings['mode'] }));
  guideModel.addEventListener('change', () => void set({ guideModel: guideModel.value }));
  doModel.addEventListener('change', () => void set({ doModel: doModel.value }));
  hotkey.addEventListener('change', () => void set({ hotkey: hotkey.value as HotkeyPreset }));
  format.addEventListener('change', () => void set({ screenshotFormat: format.value as UserSettings['screenshotFormat'] }));
  handsFree.addEventListener('change', () => void set({ handsFree: handsFree.checked }));
  muted.addEventListener('change', () => void set({ muted: muted.checked }));
  voice.addEventListener('change', () => {
    const [kind, ...rest] = voice.value.split(':');
    const id = rest.join(':');
    void set(kind === 'el' ? { voiceProvider: 'elevenlabs', elevenlabsVoiceId: id } : { voiceProvider: 'system', systemVoice: id });
  });
  api.settings.onChanged(() => void refresh());
  window.addEventListener('focus', () => void refresh());
  void refresh();
}

export function mountHistory(): void {
  const api = window.buddy;
  const list = $<HTMLOListElement>('history-list');
  const empty = $<HTMLElement>('history-empty');
  const clear = $<HTMLButtonElement>('history-clear-btn');
  let lastKey = '';

  const render = (entries: HistoryEntry[]) => {
    const key = entries.length ? `${entries.length}:${entries[0]!.ts}` : '0';
    if (key === lastKey) return;
    lastKey = key;
    empty.hidden = entries.length > 0;
    list.replaceChildren(
      ...entries.map((e) => {
        const li = document.createElement('li');
        const meta = Object.assign(document.createElement('div'), {
          className: 'meta',
          textContent: `${new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${e.mode}${e.outcome === 'ok' ? '' : ` · ${e.outcome}`}`,
        });
        const you = Object.assign(document.createElement('div'), { className: 'you', textContent: e.user });
        const said = Object.assign(document.createElement('div'), { className: 'said', textContent: e.reply });
        li.append(meta, you, said);
        return li;
      }),
    );
  };

  const refresh = async () => {
    if (document.hidden) return;
    try {
      render(await api.history.list());
    } catch {
      // main not ready yet
    }
  };
  clear.addEventListener('click', () => void api.history.clear().then(refresh));
  window.addEventListener('focus', () => void refresh());
  setInterval(() => void refresh(), 2000);
  void refresh();
}

/** The tray asked for a section: scroll to it. */
export function mountSectionLinks(): void {
  window.buddy.onShowSection((section) => {
    $<HTMLElement>(`${section === 'history' ? 'history' : 'settings'}-heading`).scrollIntoView({ behavior: 'smooth' });
  });
}
