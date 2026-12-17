// The Settings and History sections of the panel.

import type { HistoryEntry } from '../../shared/ipc';
import type { LocalModelsView } from '../../shared/localModels';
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

/** One select for every voice kind: "ko:<id>", "el:<id>" or "sys:<name>". */
function voiceValue(v: SettingsView): string {
  const s = v.settings;
  switch (v.activeVoice) {
    case 'kokoro':
      return `ko:${s.kokoroVoice}`;
    case 'elevenlabs':
      return `el:${s.elevenlabsVoiceId}`;
    default:
      return `sys:${s.systemVoice}`;
  }
}

const NAMES = { parakeet: 'now: Parakeet, free', deepgram: 'now: Deepgram', none: 'needs the free models or a Deepgram key' } as const;
const VOICE_NAMES = { kokoro: 'now: Kokoro, free', elevenlabs: 'now: ElevenLabs', system: 'now: built-in voice', muted: 'muted' } as const;

export function mountSettings(): void {
  const api = window.buddy;
  const mode = $<HTMLSelectElement>('set-mode');
  const guideModel = $<HTMLSelectElement>('set-guide-model');
  const doModel = $<HTMLSelectElement>('set-do-model');
  const voice = $<HTMLSelectElement>('set-voice');
  const sttSel = $<HTMLSelectElement>('set-stt');
  const sttNote = $<HTMLElement>('stt-note');
  const voiceActive = $<HTMLElement>('voice-active');
  const voiceNote = $<HTMLElement>('voice-note');
  const hotkey = $<HTMLSelectElement>('set-hotkey');
  const format = $<HTMLSelectElement>('set-format');
  const screensSel = $<HTMLSelectElement>('set-screens');
  const handsFree = $<HTMLInputElement>('set-hands-free');
  const muted = $<HTMLInputElement>('set-muted');
  const hotkeyNameEl = $<HTMLElement>('hotkey-name');

  const render = (v: SettingsView) => {
    const s = v.settings;
    mode.value = s.mode;
    const models = v.models.map((m) => ({ value: m.id, label: m.name }));
    options(guideModel, models, s.guideModel);
    options(doModel, models, s.doModel);
    sttSel.value = s.sttProvider;
    sttNote.textContent = NAMES[v.activeStt];
    voiceActive.textContent = VOICE_NAMES[v.activeVoice];
    const voices = [
      ...v.kokoroVoices.map((x) => ({ value: `ko:${x.id}`, label: `Free: ${x.name}` })),
      ...v.elevenlabsVoices.map((x) => ({ value: `el:${x.id}`, label: `ElevenLabs: ${x.name}` })),
      { value: 'sys:', label: 'Built-in: system default' },
      ...v.systemVoices.map((x) => ({ value: `sys:${x.id}`, label: `Built-in: ${x.name}` })),
    ];
    options(voice, voices, voiceValue(v));
    voiceNote.hidden = !v.voiceNote;
    voiceNote.textContent = v.voiceNote ?? '';
    options(
      hotkey,
      (Object.keys(HOTKEY_PRESETS) as HotkeyPreset[]).map((p) => ({ value: p, label: hotkeyName(p, api.platform) })),
      s.hotkey,
    );
    format.value = s.screenshotFormat;
    screensSel.value = s.screens;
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
  screensSel.addEventListener('change', () => void set({ screens: screensSel.value as UserSettings['screens'] }));
  handsFree.addEventListener('change', () => void set({ handsFree: handsFree.checked }));
  muted.addEventListener('change', () => void set({ muted: muted.checked }));
  sttSel.addEventListener('change', () => void set({ sttProvider: sttSel.value as UserSettings['sttProvider'] }));
  voice.addEventListener('change', () => {
    const [kind, ...rest] = voice.value.split(':');
    const id = rest.join(':');
    void set(
      kind === 'ko'
        ? { voiceProvider: 'kokoro', kokoroVoice: id }
        : kind === 'el'
          ? { voiceProvider: 'elevenlabs', elevenlabsVoiceId: id }
          : { voiceProvider: 'system', systemVoice: id },
    );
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

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

/** The download card for the free on-device models. */
export function mountLocalModels(): void {
  const api = window.buddy;
  const text = $<HTMLElement>('local-text');
  const download = $<HTMLButtonElement>('local-download');
  const cancel = $<HTMLButtonElement>('local-cancel');
  const remove = $<HTMLButtonElement>('local-remove');
  const bar = $<HTMLProgressElement>('local-progress');
  const status = $<HTMLElement>('local-status');

  const render = (v: LocalModelsView) => {
    const busy = Boolean(v.progress);
    const missing = v.models.filter((m) => !m.installed);
    const left = missing.reduce((n, m) => n + m.bytes, 0);
    download.hidden = busy || v.allInstalled;
    download.textContent = missing.length === v.models.length ? `Download (${mb(v.totalBytes)})` : `Download the rest (${mb(left)})`;
    cancel.hidden = !busy;
    remove.hidden = busy || !v.models.some((m) => m.installed);
    bar.hidden = !busy;
    if (v.progress) {
      const done = v.models.filter((m) => m.installed && m.id !== v.progress!.id).reduce((n, m) => n + m.bytes, 0);
      bar.value = Math.min(1, (done + v.progress.received) / v.totalBytes);
    }
    const label = v.progress ? v.models.find((m) => m.id === v.progress!.id)?.label : undefined;
    const lines: string[] = [];
    if (v.progress) {
      lines.push(
        v.progress.phase === 'unpacking'
          ? `Unpacking ${label}…`
          : `Downloading ${label}: ${mb(v.progress.received)} of ${mb(v.progress.total)}`,
      );
    } else if (v.allInstalled) {
      lines.push(`Installed (${mb(v.totalBytes)}). Used automatically unless you pick Deepgram or ElevenLabs below.`);
    }
    if (v.error) lines.push(v.error);
    status.hidden = lines.length === 0;
    status.textContent = lines.join(' ');
    text.textContent = v.allInstalled
      ? 'NVIDIA Parakeet listens and Kokoro speaks, on this computer. Only Claude is online.'
      : 'NVIDIA Parakeet for listening and Kokoro for the voice, free and on this computer. Downloaded once from the sherpa-onnx releases on GitHub and checked before use.';
  };

  download.addEventListener('click', () => void api.models.download());
  cancel.addEventListener('click', () => void api.models.cancel());
  remove.addEventListener('click', () => {
    if (confirm('Remove the free voice models? You can download them again later.')) void api.models.remove();
  });
  api.models.onChanged(render);
  window.addEventListener('focus', () => void api.models.status().then(render));
  void api.models.status().then(render);
}
