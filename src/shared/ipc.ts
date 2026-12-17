// IPC channel names and payload types. One place, so main and renderers agree.

import type { PermissionId, PermissionReport } from './permissions';
import type { SecretId, SecretStatus } from './secrets';
import type { LocalModelsView } from './localModels';
import type { SettingsView, UserSettings } from './settings';

export const IPC = {
  // panel -> main (invoke)
  permissionsGet: 'permissions:get',
  permissionsRequest: 'permissions:request',
  permissionsOpenSettings: 'permissions:open-settings',
  appRelaunch: 'app:relaunch',
  secretsStatus: 'secrets:status',
  secretsSet: 'secrets:set',
  actionsList: 'actions:list',
  speedSummary: 'speed:summary',
  historyList: 'history:list',
  historyClear: 'history:clear',
  settingsGet: 'settings:get',
  modelsStatus: 'models:status',
  modelsDownload: 'models:download',
  modelsCancel: 'models:cancel',
  modelsRemove: 'models:remove',
  settingsSet: 'settings:set',
  speedRun: 'speed:run',
  actionsOpenFile: 'actions:open-file',
  // main -> panel (send)
  hotkeyState: 'hotkey:state',
  panelShowLog: 'panel:show-log',
  speedProgress: 'speed:progress',
  panelShowSpeed: 'panel:show-speed',
  panelShowSection: 'panel:show-section',
  settingsChanged: 'settings:changed',
  modelsChanged: 'models:changed',
  audioPlaying: 'audio:playing',
  // main -> overlay (send)
  overlayCursor: 'overlay:cursor',
  overlayDebug: 'overlay:debug',
  buddyState: 'buddy:state',
  buddyPoint: 'buddy:point',
  buddyClearPoints: 'buddy:clear-points',
  controlState: 'control:state',
  micStart: 'mic:start',
  micStop: 'mic:stop',
  audioPlay: 'audio:play',
  audioEndOfStream: 'audio:end-of-stream',
  audioStop: 'audio:stop',
  // overlay -> main (send)
  micFrame: 'mic:frame',
  micError: 'mic:error',
  audioStarted: 'audio:started',
  audioFinished: 'audio:finished',
  controlStop: 'control:stop',
} as const;

export interface HistoryEntry {
  ts: string;
  mode: 'guide' | 'chat' | 'do';
  outcome: string;
  user: string;
  reply: string;
}

/** Latency of one interaction, in ms, by spec section 10 stage. */
export interface SpeedMs {
  releaseToFinal?: number;
  transcriptToFirstToken?: number;
  sentenceToAudio?: number;
  releaseToFirstSound?: number;
  /** Median Do mode step (Claude plus the actions and screenshot). */
  doStep?: number;
}

export interface SpeedRow {
  ts: string;
  mode: string;
  outcome: string;
  ms: SpeedMs;
}

export interface SpeedSummary {
  rows: SpeedRow[];
  medians: SpeedMs;
  budget: Required<SpeedMs>;
  /** The last speed test's report as text, if one ran. */
  lastTest?: string;
}

export type ActionLogKind =
  | 'task'
  | 'action'
  | 'confirm'
  | 'approved'
  | 'declined'
  | 'blocked'
  | 'takeover'
  | 'paused'
  | 'stopped'
  | 'limit'
  | 'done'
  | 'error';

export interface ActionLogEntry {
  ts: string;
  /** Which task (counts up from 1 each time the app starts). */
  task: number;
  kind: ActionLogKind;
  text: string;
}

/** Do mode: acting shows the border and Stop button; paused keeps the button. */
export type ControlState = 'off' | 'acting' | 'paused';

/** The Stop button while Do mode has control, in overlay coordinates (bottom centre). */
export const STOP_BUTTON = { width: 132, height: 40, bottomOffset: 110 } as const;

/** Cursor position in the overlay window's own coordinates (DIPs). */
export interface CursorPoint {
  x: number;
  y: number;
}

/** Where the buddy should fly, in the overlay window's own coordinates. */
export interface PointTarget {
  x: number;
  y: number;
  label: string;
}

export type BuddyMode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'acting' | 'error';

export interface BuddyState {
  mode: BuddyMode;
  /** What it heard (while listening) or what it is saying. */
  caption?: string;
  captionKind?: 'user' | 'assistant' | 'notice';
}

/** One chunk of mono signed 16-bit little-endian PCM. */
export interface PcmChunk {
  turnId: number;
  sampleRate: number;
  pcm: Uint8Array;
}

export interface TurnRef {
  turnId: number;
}

export type HotkeyState = 'idle' | 'pressed' | 'not-running';

/** The API the preload script exposes on `window.buddy`. */
export interface BuddyApi {
  platform: string;
  permissions: {
    get(): Promise<PermissionReport>;
    request(id: PermissionId): Promise<PermissionReport>;
    openSettings(id: PermissionId): Promise<void>;
  };
  secrets: {
    status(): Promise<SecretStatus[]>;
    set(id: SecretId, value: string): Promise<SecretStatus[]>;
  };
  app: {
    relaunch(): Promise<void>;
  };
  history: {
    list(): Promise<HistoryEntry[]>;
    /** Clears the list and what the buddy remembers of the conversation. */
    clear(): Promise<void>;
  };
  settings: {
    get(): Promise<SettingsView>;
    set(change: Partial<UserSettings>): Promise<SettingsView>;
    onChanged(cb: () => void): () => void;
  };
  /** Free on-device speech models (Parakeet, Kokoro, Silero VAD). */
  models: {
    status(): Promise<LocalModelsView>;
    /** Starts downloading what is missing; progress arrives via onChanged. */
    download(): Promise<void>;
    cancel(): Promise<void>;
    remove(): Promise<void>;
    onChanged(cb: (v: LocalModelsView) => void): () => void;
  };
  /** The tray asked to show a section: 'settings' | 'history'. */
  onShowSection(cb: (section: string) => void): () => void;
  speed: {
    summary(): Promise<SpeedSummary>;
    /** Asks for confirmation in main, then runs the speed test. */
    run(): Promise<void>;
    onProgress(cb: (text: string) => void): () => void;
    /** The tray asked to show the speed section. */
    onShow(cb: () => void): () => void;
  };
  actions: {
    list(): Promise<ActionLogEntry[]>;
    openFile(): Promise<void>;
    /** The tray asked to show the action log. */
    onShow(cb: () => void): () => void;
  };
  hotkey: {
    onState(cb: (s: HotkeyState) => void): () => void;
  };
  overlay: {
    /** Returns an unsubscribe function. */
    onCursor(cb: (p: CursorPoint) => void): () => void;
    onDebug(cb: (on: boolean) => void): () => void;
    onState(cb: (s: BuddyState) => void): () => void;
    onPoint(cb: (p: PointTarget) => void): () => void;
    onClearPoints(cb: () => void): () => void;
    /** Do mode has control: show the border and Stop button. */
    onControl(cb: (state: ControlState) => void): () => void;
    /** The Stop button was clicked. */
    stop(): void;
  };
  mic: {
    onStart(cb: (t: TurnRef) => void): () => void;
    onStop(cb: () => void): () => void;
    sendFrame(pcm: ArrayBuffer): void;
    reportError(message: string): void;
  };
  audio: {
    onPlay(cb: (c: PcmChunk) => void): () => void;
    onEndOfStream(cb: (t: TurnRef) => void): () => void;
    onStop(cb: () => void): () => void;
    reportStarted(t: TurnRef): void;
    reportFinished(t: TurnRef): void;
    /** Audio started or stopped coming out of the speakers (hands-free echo guard). */
    reportPlaying(playing: boolean): void;
  };
}
