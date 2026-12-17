// App settings. Model IDs, providers and limits live here so swapping one is a
// config change. Persistence of user choices arrives with the settings panel
// work in later milestones.

import type { HotkeyPreset } from '../shared/settings';

export type TtsProvider = 'auto' | 'kokoro' | 'elevenlabs' | 'system';
export type SttProvider = 'auto' | 'parakeet' | 'deepgram';
export type Effort = 'low' | 'medium' | 'high';

export interface AppConfig {
  overlay: {
    /** How often main samples the real cursor, per second. */
    cursorPollHz: number;
    /** Show a dashed border so you can see where the overlay is. */
    debugBorder: boolean;
  };
  hotkey: {
    /** The two modifier keys held to talk (panel: Push to talk keys). */
    preset: HotkeyPreset;
    /** Ignore a press shorter than this (accidental taps). */
    minHoldMs: number;
    /** Two Escape presses within this window stop everything. */
    escapeTwiceWindowMs: number;
  };
  llm: {
    guideModel: string;
    effort: Effort;
    /**
     * Guide mode thinking. "off" answers sooner; the speed test measures
     * whether pointing gets worse without it.
     */
    thinking: 'off' | 'adaptive';
    maxTokens: number;
    /** Text turns (user + assistant pairs) kept in history. */
    historyTurns: number;
  };
  stt: {
    /** auto: Parakeet if downloaded, else Deepgram. */
    provider: SttProvider;
    deepgram: {
      url: string;
      model: string;
      sampleRate: number;
      /** After ForceEndTurn, give up waiting for EndOfTurn after this. */
      finalizeTimeoutMs: number;
    };
  };
  tts: {
    provider: TtsProvider;
    /** Captions only: no voice. */
    muted: boolean;
    elevenlabs: {
      voiceId: string;
      modelId: string;
      /** Raw PCM so playback can start and stop instantly. */
      outputFormat: 'pcm_16000' | 'pcm_22050' | 'pcm_24000';
      /** Seconds the pre-opened socket may sit idle. Max 180. */
      inactivityTimeoutS: number;
    };
    system: {
      /** macOS `say` voice; empty means the system default. */
      voice: string;
      sampleRate: number;
    };
    kokoro: {
      /** A Kokoro v1.0 English voice id, e.g. af_heart. */
      voice: string;
      speed: number;
    };
  };
  /** Free on-device models (sherpa-onnx): Parakeet, Kokoro, Silero VAD. */
  local: {
    /** CPU threads per model. */
    threads: number;
    /** Live caption refresh while you talk. */
    partialEveryMs: number;
    vad: {
      /** Speech probability needed to count as speech. */
      threshold: number;
      /** Hands-free: this much quiet ends your turn. */
      endSilenceMs: number;
      minSpeechMs: number;
    };
  };
  handsFree: {
    /** Listen all the time and answer when you stop talking (no hotkey). */
    enabled: boolean;
    /** Turn hands-free off after this long with nothing said. */
    idleOffMinutes: number;
    /** Flux end-of-turn confidence, 0.5 to 0.9 (higher waits longer). */
    eotThreshold: number;
    /** Flux: end the turn after this much silence regardless, ms. */
    eotTimeoutMs: number;
    /** Ignore the microphone for this long after the buddy stops talking. */
    echoTailMs: number;
  };
  chunker: {
    /** Split a long sentence after about this many words. */
    maxWords: number;
  };
  screen: {
    /** Long edge of the screenshot sent to Claude, px. */
    maxLongEdge: number;
    /** PNG for accuracy; JPEG is smaller. The pointing test compares both. */
    format: 'png' | 'jpeg';
    jpegQuality: number;
    /** Wait this long for the screenshot before answering without it. */
    captureTimeoutMs: number;
    /** Guide mode sees every screen (true) or only the pointer's. */
    allScreens: boolean;
    /** Most screens sent to Claude at once (each is about 1,300 tokens). */
    maxScreens: number;
    /** After hiding the overlay, let the window server redraw before capturing. */
    hideSettleMs: number;
  };
  guide: {
    /** Most points Claude may make in one answer. */
    maxPoints: number;
  };
  mode: {
    /** auto picks from what you say; guide and do force a mode (tray menu). */
    setting: 'auto' | 'guide' | 'do';
  };
  do: {
    /** Sonnet for accurate clicks; the tray's "fast" choice uses Haiku. */
    model: string;
    fastModel: string;
    fast: boolean;
    effort: Effort;
    maxTokens: number;
    /** Claude turns per run before it stops and asks (spec: 40). */
    maxSteps: number;
    /** Time per run before it stops and asks (spec: 5 minutes). */
    maxMinutes: number;
    /** Screenshots and zooms per task; the API allows 100 images. */
    maxImages: number;
    /** Wait after actions before the screenshot that shows their result. */
    settleMs: number;
    /** A task that finished this recently still takes follow-ups ("yes"). */
    followUpSeconds: number;
  };
  input: {
    /** Mouse glide time, ms (spec: 120 to 200). 0 jumps. */
    glideMs: number;
    /** Characters per typing chunk; stop is checked between chunks. */
    typeChunk: number;
    /** Longest wait or key hold, seconds (spec: cap wait at 10). */
    maxWaitS: number;
  };
  safety: {
    /** Give up reading a button's label after this; then Claude's own words decide. */
    readTimeoutMs: number;
  };
  takeover: {
    /** Mouse movement away from the agent's position that counts as you. */
    tolerancePx: number;
    graceMs: number;
    pollMs: number;
  };
  debug: {
    /** Write every screenshot to <userData>/logs/screenshots. Off by default. */
    saveScreenshots: boolean;
  };
}

export const defaultConfig: AppConfig = {
  overlay: {
    cursorPollHz: 60,
    debugBorder: false,
  },
  hotkey: {
    preset: 'ctrl+alt',
    minHoldMs: 150,
    escapeTwiceWindowMs: 1000,
  },
  llm: {
    guideModel: 'claude-haiku-5-5',
    effort: 'low',
    thinking: 'off',
    maxTokens: 1024,
    historyTurns: 10,
  },
  stt: {
    provider: 'auto',
    deepgram: {
      url: 'wss://api.deepgram.com/v2/listen',
      model: 'flux-general-en',
      sampleRate: 16000,
      finalizeTimeoutMs: 1500,
    },
  },
  tts: {
    provider: 'auto',
    muted: false,
    elevenlabs: {
      // "Rachel", a long-standing premade voice. Change it in config.
      voiceId: '21m00Tcm4TlvDq8ikWAM',
      modelId: 'eleven_flash_v2_5',
      outputFormat: 'pcm_24000',
      inactivityTimeoutS: 60,
    },
    system: {
      voice: '',
      sampleRate: 22050,
    },
    kokoro: {
      voice: 'af_heart',
      speed: 1.0,
    },
  },
  local: {
    // 4 measured fastest on the dev Mac (2 performance + 4 efficiency cores).
    threads: 4,
    partialEveryMs: 1000,
    vad: {
      threshold: 0.5,
      endSilenceMs: 700,
      minSpeechMs: 250,
    },
  },
  handsFree: {
    enabled: false,
    idleOffMinutes: 10,
    eotThreshold: 0.75,
    eotTimeoutMs: 3000,
    echoTailMs: 400,
  },
  chunker: {
    maxWords: 12,
  },
  screen: {
    maxLongEdge: 1280,
    format: 'png',
    jpegQuality: 80,
    captureTimeoutMs: 1500,
    allScreens: true,
    maxScreens: 3,
    hideSettleMs: 50,
  },
  guide: {
    maxPoints: 3,
  },
  mode: {
    setting: 'auto',
  },
  do: {
    model: 'claude-sonnet-5-5',
    fastModel: 'claude-haiku-5-5',
    fast: false,
    effort: 'low',
    maxTokens: 4096,
    maxSteps: 40,
    maxMinutes: 5,
    maxImages: 80,
    settleMs: 300,
    followUpSeconds: 90,
  },
  input: {
    glideMs: 150,
    typeChunk: 8,
    maxWaitS: 10,
  },
  safety: {
    readTimeoutMs: 1500,
  },
  takeover: {
    tolerancePx: 12,
    graceMs: 300,
    pollMs: 100,
  },
  debug: {
    saveScreenshots: process.env['VOICE_BUDDY_SAVE_SCREENSHOTS'] === '1',
  },
};

export const config: AppConfig = structuredClone(defaultConfig);
