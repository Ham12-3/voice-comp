// App settings. Model IDs, providers and limits live here so swapping one is a
// config change. Persistence of user choices arrives with the settings panel
// work in later milestones.

export type TtsProvider = 'auto' | 'elevenlabs' | 'system';
export type Effort = 'low' | 'medium' | 'high';

export interface AppConfig {
  overlay: {
    /** How often main samples the real cursor, per second. */
    cursorPollHz: number;
    /** Show a dashed border so you can see where the overlay is. */
    debugBorder: boolean;
  };
  hotkey: {
    /** Ignore a press shorter than this (accidental taps). */
    minHoldMs: number;
    /** Two Escape presses within this window stop everything. */
    escapeTwiceWindowMs: number;
  };
  llm: {
    guideModel: string;
    effort: Effort;
    maxTokens: number;
    /** Text turns (user + assistant pairs) kept in history. */
    historyTurns: number;
  };
  stt: {
    provider: 'deepgram';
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
    /** After hiding the overlay, let the window server redraw before capturing. */
    hideSettleMs: number;
  };
  guide: {
    /** Most points Claude may make in one answer. */
    maxPoints: number;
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
    minHoldMs: 150,
    escapeTwiceWindowMs: 1000,
  },
  llm: {
    guideModel: 'claude-haiku-5-5',
    effort: 'low',
    maxTokens: 1024,
    historyTurns: 10,
  },
  stt: {
    provider: 'deepgram',
    deepgram: {
      url: 'wss://api.deepgram.com/v2/listen',
      model: 'flux-general-en',
      sampleRate: 16000,
      finalizeTimeoutMs: 1500,
    },
  },
  tts: {
    provider: 'auto',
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
  },
  chunker: {
    maxWords: 12,
  },
  screen: {
    maxLongEdge: 1280,
    format: 'png',
    jpegQuality: 80,
    captureTimeoutMs: 1500,
    hideSettleMs: 50,
  },
  guide: {
    maxPoints: 3,
  },
  debug: {
    saveScreenshots: process.env['VOICE_BUDDY_SAVE_SCREENSHOTS'] === '1',
  },
};

export const config: AppConfig = structuredClone(defaultConfig);
