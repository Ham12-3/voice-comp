// Builds the voice assistant from its parts and connects it to the overlay
// window, the hotkey and IPC. Provider choice happens here, so swapping one is
// a config change.

import { app, ipcMain, type IpcMainEvent } from 'electron';
import { join } from 'node:path';
import { IPC, type BuddyState, type HotkeyState, type TurnRef } from '../shared/ipc';
import { ClaudeClient, describeClaudeError } from './agent/claudeClient';
import { ChatHistory } from './agent/history';
import { config } from './config';
import { createHotkeys, type HotkeyService } from './hotkeys';
import { createLogger } from './logger';
import { Orchestrator, type UiPort } from './orchestrator';
import { ScreenService } from './screen/capture';
import { getSecret } from './secrets';
import { JsonlTimingSink } from './timings';
import { DeepgramFluxClient } from './voice/stt/deepgram';
import { ElevenLabsTts } from './voice/tts/elevenlabs';
import { SystemTts } from './voice/tts/system';
import type { TtsClient } from './voice/tts/types';
import type { Overlay } from './windows/overlay';

const log = createLogger('assistant');

export interface Assistant {
  orchestrator: Orchestrator;
  claude: ClaudeClient;
  hotkeys: HotkeyService;
  stop(): void;
}

export function createAssistant(
  overlay: Overlay,
  onHotkeyState: (s: HotkeyState) => void,
): Assistant {
  const send = (channel: string, payload?: unknown) => {
    const wc = overlay.window?.webContents;
    if (wc && !wc.isDestroyed()) wc.send(channel, payload);
  };

  const ui: UiPort = {
    setState: (s: BuddyState) => {
      if (s.mode === 'idle' || s.mode === 'error') overlay.releaseSoon();
      send(IPC.buddyState, s);
    },
    micStart: (turnId) => send(IPC.micStart, { turnId } satisfies TurnRef),
    micStop: () => send(IPC.micStop),
    playAudio: (turnId, chunk) =>
      send(IPC.audioPlay, { turnId, sampleRate: chunk.sampleRate, pcm: chunk.pcm }),
    endAudio: (turnId) => send(IPC.audioEndOfStream, { turnId } satisfies TurnRef),
    stopAudio: () => send(IPC.audioStop),
    pointAt: (p, label) => overlay.pointAt(p, label),
    clearPoints: () => overlay.clearPoints(),
  };

  const claude = new ClaudeClient(() => getSecret('anthropic'));
  const elevenlabs = new ElevenLabsTts(() => getSecret('elevenlabs'));
  const systemTts = new SystemTts();
  const pickTts = (): TtsClient => {
    const p = config.tts.provider;
    if (p === 'elevenlabs') return elevenlabs;
    if (p === 'system') return systemTts;
    return getSecret('elevenlabs') ? elevenlabs : systemTts;
  };

  const orchestrator = new Orchestrator({
    stt: new DeepgramFluxClient(() => getSecret('deepgram')),
    pickTts,
    llm: {
      model: config.llm.guideModel,
      warm: () => claude.warm(),
      stream: (opts) => claude.stream(opts),
      describeError: describeClaudeError,
    },
    ui,
    history: new ChatHistory(config.llm.historyTurns),
    timings: new JsonlTimingSink(join(app.getPath('userData'), 'logs')),
    screen: new ScreenService((fn) => overlay.withHidden(fn)),
    maxWords: config.chunker.maxWords,
    maxPoints: config.guide.maxPoints,
    captureTimeoutMs: config.screen.captureTimeoutMs,
    log: (msg, data) => log.warn(msg, data),
  });

  // Only the overlay may send audio events.
  const fromOverlay = (e: IpcMainEvent) => e.sender === overlay.window?.webContents;

  const onFrame = (e: IpcMainEvent, pcm: unknown) => {
    if (!fromOverlay(e)) return;
    if (pcm instanceof ArrayBuffer) orchestrator.micFrame(Buffer.from(pcm));
    else if (ArrayBuffer.isView(pcm)) {
      orchestrator.micFrame(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    }
  };
  const onMicError = (e: IpcMainEvent, message: unknown) => {
    if (fromOverlay(e)) orchestrator.micError(String(message).slice(0, 200));
  };
  const onStarted = (e: IpcMainEvent, t: unknown) => {
    if (fromOverlay(e) && isTurnRef(t)) orchestrator.audioStarted(t.turnId);
  };
  const onFinished = (e: IpcMainEvent, t: unknown) => {
    if (fromOverlay(e) && isTurnRef(t)) orchestrator.audioFinished(t.turnId);
  };
  ipcMain.on(IPC.micFrame, onFrame);
  ipcMain.on(IPC.micError, onMicError);
  ipcMain.on(IPC.audioStarted, onStarted);
  ipcMain.on(IPC.audioFinished, onFinished);

  const hotkeys = createHotkeys();
  hotkeys.on('down', () => {
    onHotkeyState('pressed');
    orchestrator.hotkeyDown();
  });
  hotkeys.on('up', () => {
    onHotkeyState('idle');
    orchestrator.hotkeyUp();
  });
  hotkeys.on('cancel', () => {
    onHotkeyState('idle');
    orchestrator.hotkeyCancel();
  });
  hotkeys.on('escapeTwice', () => orchestrator.stopAll());
  hotkeys.start();

  return {
    orchestrator,
    claude,
    hotkeys,
    stop: () => {
      hotkeys.stop();
      ipcMain.off(IPC.micFrame, onFrame);
      ipcMain.off(IPC.micError, onMicError);
      ipcMain.off(IPC.audioStarted, onStarted);
      ipcMain.off(IPC.audioFinished, onFinished);
    },
  };
}

function isTurnRef(v: unknown): v is TurnRef {
  return typeof v === 'object' && v !== null && typeof (v as TurnRef).turnId === 'number';
}
