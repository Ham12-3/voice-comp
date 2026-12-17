// Builds the voice assistant from its parts and connects it to the overlay
// window, the hotkey and IPC. Provider choice happens here, so swapping one is
// a config change.

import { app, ipcMain, nativeImage, type IpcMainEvent } from 'electron';
import { join } from 'node:path';
import { IPC, type BuddyState, type HotkeyState, type TurnRef } from '../shared/ipc';
import { ClaudeClient, describeClaudeError } from './agent/claudeClient';
import { DoTask } from './agent/doMode';
import { DO_PROMPT } from './agent/prompts';
import { InputExecutor } from './control/executor';
import { createRobotDriver, SCROLL_UNITS_PER_CLICK } from './control/robotDriver';
import { createRegionReader } from './control/regionReader';
import { SafetyGate } from './control/safetyGate';
import { TakeoverDetector } from './control/takeoverDetector';
import { VisionTextReader, type TextReader } from './control/textReader';
import { WindowsTextReader } from './control/windowsTextReader';
import type { ActionLog } from './actionLog';
import { ConversationLog } from './conversationLog';
import { HandsFree } from './voice/handsFree';
import { SilentTts } from './voice/tts/silent';
import { ChatHistory } from './agent/history';
import { config } from './config';
import { createHotkeys, type HotkeyService } from './hotkeys';
import { createLogger } from './logger';
import { Orchestrator, type UiPort } from './orchestrator';
import { ScreenService } from './screen/capture';
import { getSecret } from './secrets';
import type { SpeedTestDeps } from './speed/speedTest';
import { JsonlTimingSink } from './timings';
import { DeepgramFluxClient } from './voice/stt/deepgram';
import { ParakeetStt } from './voice/stt/parakeet';
import { KokoroTts } from './voice/tts/kokoro';
import { LocalEngines } from './voice/local/engines';
import type { ModelStore } from './voice/local/models';
import { activeStt, activeVoice, SttRouter, type LocalAvailability } from './voice/providers';
import { ElevenLabsTts } from './voice/tts/elevenlabs';
import { SystemTts } from './voice/tts/system';
import type { TtsClient } from './voice/tts/types';
import type { Overlay } from './windows/overlay';

const log = createLogger('assistant');

export interface Assistant {
  orchestrator: Orchestrator;
  claude: ClaudeClient;
  hotkeys: HotkeyService;
  timings: JsonlTimingSink;
  conversation: ConversationLog;
  /** Forget the conversation: the History list and what Claude is sent. */
  clearConversation(): void;
  /** Turns hands-free on or off. Returns why it could not, if it could not. */
  setHandsFree(on: boolean): string | undefined;
  /** Load whichever on-device models are now chosen (after a settings change or download). */
  warmLocal(): void;
  /** The providers the speed test measures; undefined where there is no key. */
  speedDeps(): Omit<SpeedTestDeps, 'progress'>;
  stop(): void;
}

export interface AssistantHooks {
  onHotkeyState(s: HotkeyState): void;
  /** Hands-free turned itself off (quiet too long, or Deepgram failed). */
  onHandsFreeOff?(): void;
}

export function createAssistant(
  overlay: Overlay,
  actionLog: ActionLog,
  hooks: AssistantHooks,
  models: ModelStore,
  local: LocalAvailability,
): Assistant {
  const onHotkeyState = (s: HotkeyState) => hooks.onHotkeyState(s);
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
    // The Stop button takes clicks only when the agent is not moving the mouse.
    setControl: (state) =>
      overlay.setControl(state, () => !executor.busy && executor.msSinceInput > config.takeover.graceMs),
  };

  const claude = new ClaudeClient(() => getSecret('anthropic'));
  // Free on-device speech (Parakeet, Kokoro), downloaded on request.
  const engines = new LocalEngines(models);
  const parakeet = new ParakeetStt(engines);
  const kokoro = new KokoroTts(engines);
  const deepgram = new DeepgramFluxClient(() => getSecret('deepgram'));
  const stt = new SttRouter(local, parakeet, deepgram);
  const timings = new JsonlTimingSink(join(app.getPath('userData'), 'logs'));
  const elevenlabs = new ElevenLabsTts(() => getSecret('elevenlabs'));
  const systemTts = new SystemTts();
  const silentTts = new SilentTts();
  const pickTts = (): TtsClient => {
    switch (activeVoice(local.state, Boolean(getSecret('elevenlabs')))) {
      case 'muted':
        return silentTts;
      case 'kokoro':
        return local.state.localVoice ? kokoro : systemTts;
      case 'elevenlabs':
        return elevenlabs;
      default:
        return systemTts;
    }
  };
  // Load the chosen on-device models in the background, so the first
  // question doesn't wait for them (about a second each).
  const warmLocal = () => {
    if (activeStt(local.state, Boolean(getSecret('deepgram'))) === 'parakeet' && local.state.localStt) parakeet.warm();
    if (activeVoice(local.state, Boolean(getSecret('elevenlabs'))) === 'kokoro' && local.state.localVoice) kokoro.prepare();
  };
  void local.refresh().then(warmLocal);

  const screenService = new ScreenService((fn) => overlay.withHidden(fn));
  const executor = new InputExecutor(createRobotDriver(), {
    glideMs: config.input.glideMs,
    typeChunk: config.input.typeChunk,
    scrollUnitsPerClick: SCROLL_UNITS_PER_CLICK,
    maxWaitS: config.input.maxWaitS,
  });
  const takeover = new TakeoverDetector(executor, config.takeover);
  let watchGen = 0;

  // On-device text reading for the safety check: Vision on macOS, the
  // built-in OCR engine on Windows.
  let textReader: TextReader | undefined;
  let stopTextReader = () => undefined as void;
  if (process.platform === 'darwin') {
    const vision = new VisionTextReader();
    // A blank image is enough to load the recognition model at startup.
    vision.warm(nativeImage.createFromBitmap(Buffer.alloc(64 * 32 * 4, 255), { width: 64, height: 32 }).toPNG());
    textReader = vision;
  } else if (process.platform === 'win32') {
    const winOcr = new WindowsTextReader();
    winOcr.warm();
    textReader = winOcr;
    stopTextReader = () => winOcr.stop();
  }
  const gate = new SafetyGate(
    textReader ? createRegionReader(textReader, config.safety.readTimeoutMs) : undefined,
    (msg, data) => log.warn(msg, data),
  );

  const chatHistory = new ChatHistory(config.llm.historyTurns);
  const conversation = new ConversationLog();

  const orchestrator = new Orchestrator({
    stt,
    pickTts,
    llm: {
      // A getter: the model can change in settings while the app runs.
      get model() {
        return config.llm.guideModel;
      },
      warm: () => claude.warm(),
      stream: (opts) => claude.stream(opts),
      describeError: describeClaudeError,
    },
    ui,
    history: chatHistory,
    onTurnLogged: (entry) => conversation.add(entry),
    timings,
    screen: screenService,
    allScreens: () => config.screen.allScreens,
    agent: {
      model: () => (config.do.fast ? config.do.fastModel : config.do.model),
      setting: () => config.mode.setting,
      followUpMs: config.do.followUpSeconds * 1000,
      newTask: (shot, request, screens) => {
        const fast = config.do.fast;
        const model = fast ? config.do.fastModel : config.do.model;
        log.info('do task', { model });
        const task = new DoTask(
          {
            llm: {
              step: (o) =>
                claude.agentStep({
                  ...o,
                  model,
                  effort: config.do.effort,
                  // Sonnet 5.5: no extended thinking, short spoken notes between
                  // tools. Haiku 5.5 (fast): thinking off.
                  thinking: model.startsWith('claude-sonnet-5-5') ? 'between_tools' : 'disabled',
                  maxTokens: config.do.maxTokens,
                  system: DO_PROMPT,
                }),
            },
            screen: screenService,
            exec: executor,
            gate,
            onDisplay: (id) => overlay.focusDisplay(id),
            limits: {
              maxSteps: config.do.maxSteps,
              maxMs: config.do.maxMinutes * 60_000,
              maxImages: config.do.maxImages,
              settleMs: config.do.settleMs,
            },
          },
          shot,
          request,
          screens,
        );
        overlay.focusDisplay(shot.displayId);
        return task;
      },
      watchTakeover: (cb) => {
        const gen = ++watchGen;
        // The agent's position from an earlier run is stale now.
        executor.resetAgentPosition();
        takeover.start((why) => {
          log.info('takeover', { why });
          cb(why);
        });
        return () => {
          if (gen === watchGen) takeover.stop();
        };
      },
      stopWatching: () => takeover.stop(),
      log: (kind, text) => actionLog.add(kind, text),
      newTaskLogged: (request) => actionLog.newTask(request),
    },
    maxWords: config.chunker.maxWords,
    maxPoints: config.guide.maxPoints,
    captureTimeoutMs: config.screen.captureTimeoutMs,
    log: (msg, data) => log.warn(msg, data),
  });

  // Only the overlay may send audio events.
  const fromOverlay = (e: IpcMainEvent) => e.sender === overlay.window?.webContents;

  // Hands-free: the mic stays on and Deepgram finds where you start and stop.
  const handsFree = new HandsFree({
    stt,
    target: orchestrator,
    micStart: () => ui.micStart(0),
    micStop: () => ui.micStop(),
    notice: (text) => ui.setState({ mode: 'idle', caption: text, captionKind: 'notice' }),
    onAutoOff: (reason) => {
      log.info('hands-free turned itself off', { reason });
      hooks.onHandsFreeOff?.();
    },
    idleOffMs: config.handsFree.idleOffMinutes * 60_000,
    echoTailMs: config.handsFree.echoTailMs,
    log: (msg, data) => log.info(msg, data),
  });

  const onFrame = (e: IpcMainEvent, pcm: unknown) => {
    if (!fromOverlay(e)) return;
    let buf: Buffer | undefined;
    if (pcm instanceof ArrayBuffer) buf = Buffer.from(pcm);
    else if (ArrayBuffer.isView(pcm)) buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    if (!buf) return;
    if (handsFree.active) handsFree.push(buf);
    else orchestrator.micFrame(buf);
  };
  const onPlaying = (e: IpcMainEvent, playing: unknown) => {
    if (fromOverlay(e)) handsFree.setPlaying(playing === true);
  };
  ipcMain.on(IPC.audioPlaying, onPlaying);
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
  const onStop = (e: IpcMainEvent) => {
    if (fromOverlay(e)) orchestrator.stopAll();
  };
  ipcMain.on(IPC.controlStop, onStop);

  const hotkeys = createHotkeys();
  // In hands-free mode the hotkey only interrupts; your voice starts turns.
  hotkeys.on('down', () => {
    onHotkeyState('pressed');
    if (handsFree.active) orchestrator.interrupt();
    else orchestrator.hotkeyDown();
  });
  hotkeys.on('up', () => {
    onHotkeyState('idle');
    if (!handsFree.active) orchestrator.hotkeyUp();
  });
  hotkeys.on('cancel', () => {
    onHotkeyState('idle');
    if (!handsFree.active) orchestrator.hotkeyCancel();
  });
  hotkeys.on('started', () => onHotkeyState('idle'));
  hotkeys.on('escapeTwice', () => orchestrator.stopAll());
  hotkeys.on('otherKey', () => takeover.keyPressed());
  hotkeys.on('enter', () => orchestrator.confirmKey());
  hotkeys.start();

  return {
    orchestrator,
    claude,
    hotkeys,
    timings,
    conversation,
    clearConversation: () => {
      conversation.clear();
      chatHistory.clear();
    },
    setHandsFree: (on) => {
      if (!on) {
        handsFree.stop();
        return undefined;
      }
      const problem = stt.problem();
      if (problem) return problem;
      try {
        orchestrator.stopAll();
        handsFree.start();
        return undefined;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
    warmLocal,
    speedDeps: () => ({
      claude,
      ...(getSecret('deepgram') ? { stt: deepgram } : {}),
      ...(local.state.localStt ? { parakeet } : {}),
      ...(local.state.localVoice ? { kokoro } : {}),
      active: {
        stt: activeStt(local.state, Boolean(getSecret('deepgram'))),
        voice: activeVoice(local.state, Boolean(getSecret('elevenlabs'))),
      },
      ...(getSecret('elevenlabs') ? { elevenlabs } : {}),
      systemTts,
    }),
    stop: () => {
      handsFree.stop();
      stopTextReader();
      ipcMain.off(IPC.audioPlaying, onPlaying);
      hotkeys.stop();
      ipcMain.off(IPC.micFrame, onFrame);
      ipcMain.off(IPC.micError, onMicError);
      ipcMain.off(IPC.audioStarted, onStarted);
      ipcMain.off(IPC.audioFinished, onFinished);
      ipcMain.off(IPC.controlStop, onStop);
      orchestrator.stopAll();
    },
  };
}

function isTurnRef(v: unknown): v is TurnRef {
  return typeof v === 'object' && v !== null && typeof (v as TurnRef).turnId === 'number';
}
