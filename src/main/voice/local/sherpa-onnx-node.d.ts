// The parts of sherpa-onnx-node (2.0.x) this app uses. The package ships
// JavaScript only; these types follow its types.js.

declare module 'sherpa-onnx-node' {
  export interface Wave {
    samples: Float32Array;
    sampleRate: number;
  }

  export interface OfflineRecognizerConfig {
    featConfig?: { sampleRate?: number; featureDim?: number };
    modelConfig: {
      transducer?: { encoder: string; decoder: string; joiner: string };
      tokens: string;
      numThreads?: number;
      provider?: string;
      modelType?: string;
      debug?: number;
    };
    decodingMethod?: string;
  }

  export class OfflineStream {
    acceptWaveform(w: Wave): void;
  }

  export class OfflineRecognizer {
    static createAsync(config: OfflineRecognizerConfig): Promise<OfflineRecognizer>;
    createStream(): OfflineStream;
    decodeAsync(stream: OfflineStream): Promise<void>;
    getResult(stream: OfflineStream): { text: string };
  }

  export interface OfflineTtsConfig {
    model: {
      kokoro?: {
        model: string;
        voices: string;
        tokens: string;
        dataDir?: string;
        lexicon?: string;
        lang?: string;
        lengthScale?: number;
      };
      numThreads?: number;
      provider?: string;
      debug?: number;
    };
    maxNumSentences?: number;
  }

  export class OfflineTts {
    static createAsync(config: OfflineTtsConfig): Promise<OfflineTts>;
    readonly sampleRate: number;
    readonly numSpeakers: number;
    generateAsync(req: {
      text: string;
      sid: number;
      speed: number;
      /** Must be false in Electron (external buffers are not allowed). */
      enableExternalBuffer: boolean;
      /** Return 0 or false to stop generating. */
      onProgress?: (info: { samples: Float32Array; progress: number }) => number | boolean | void;
    }): Promise<Wave>;
  }

  export interface VadConfig {
    sileroVad: {
      model: string;
      threshold?: number;
      minSilenceDuration?: number;
      minSpeechDuration?: number;
      windowSize?: number;
      maxSpeechDuration?: number;
    };
    sampleRate: number;
    numThreads?: number;
    provider?: string;
    debug?: number;
  }

  export class Vad {
    constructor(config: VadConfig, bufferSizeInSeconds: number);
    acceptWaveform(samples: Float32Array): void;
    isEmpty(): boolean;
    isDetected(): boolean;
    front(enableExternalBuffer?: boolean): { samples: Float32Array; start: number };
    pop(): void;
    reset(): void;
    flush(): void;
  }

  export const version: string;
}
