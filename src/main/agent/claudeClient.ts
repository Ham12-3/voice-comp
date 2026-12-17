// Claude via the official SDK, streaming. Text in, text deltas out.
//
// Credentials: the key saved in settings; otherwise the SDK's own lookup
// (ANTHROPIC_API_KEY, or an `ant auth login` profile in development).

import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config';
import { createLogger } from '../logger';
import type { ChatMessage } from './history';

const log = createLogger('claude');
const WARM_EVERY_MS = 30_000;

export interface ImageInput {
  data: Buffer;
  mediaType: 'image/png' | 'image/jpeg';
}

export interface StreamOptions {
  system: string;
  history: ChatMessage[];
  user: string;
  /** Sent before the user text, as Anthropic recommends for images. */
  image?: ImageInput;
  /** Overrides config.llm.guideModel (used by the pointing test). */
  model?: string;
  signal: AbortSignal;
  onText(delta: string): void;
}

export interface StreamResult {
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export class ClaudeClient {
  private client: Anthropic | undefined;
  private clientKey: string | undefined;
  private lastWarm = 0;

  constructor(private readonly getKey: () => string | undefined) {}

  /**
   * Opens (or refreshes) the HTTPS connection while the user is still
   * talking, so the real request skips the TLS handshake.
   */
  warm(): void {
    const now = Date.now();
    if (now - this.lastWarm < WARM_EVERY_MS) return;
    this.lastWarm = now;
    try {
      this.get()
        .models.retrieve(config.llm.guideModel)
        .catch((err: unknown) => log.debug('warm-up failed', { err: String(err) }));
    } catch (err) {
      log.debug('warm-up skipped', { err: String(err) });
    }
  }

  async stream(opts: StreamOptions): Promise<StreamResult> {
    const stream = this.get().messages.stream(
      {
        model: opts.model ?? config.llm.guideModel,
        max_tokens: config.llm.maxTokens,
        output_config: { effort: config.llm.effort },
        system: [{ type: 'text', text: opts.system, cache_control: { type: 'ephemeral' } }],
        messages: [...opts.history, { role: 'user', content: userContent(opts) }],
      },
      { signal: opts.signal },
    );

    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        opts.onText(event.delta.text);
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === 'refusal') log.warn('refusal', { details: final.stop_details });
    return {
      stopReason: final.stop_reason,
      inputTokens: final.usage.input_tokens,
      outputTokens: final.usage.output_tokens,
      cacheReadTokens: final.usage.cache_read_input_tokens ?? 0,
    };
  }

  private get(): Anthropic {
    const key = this.getKey();
    if (!this.client || key !== this.clientKey) {
      this.client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
      this.clientKey = key;
    }
    return this.client;
  }
}

function userContent(opts: StreamOptions): string | Anthropic.ContentBlockParam[] {
  if (!opts.image) return opts.user;
  return [
    {
      type: 'image',
      source: {
        type: 'base64',
        media_type: opts.image.mediaType,
        data: opts.image.data.toString('base64'),
      },
    },
    { type: 'text', text: opts.user },
  ];
}

/** A short, speakable explanation of an API failure. */
export function describeClaudeError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) {
    return 'My Claude key was rejected. Check it in settings.';
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return 'This Claude key is not allowed to use that model.';
  }
  if (err instanceof Anthropic.RateLimitError) {
    return 'Claude is rate limiting me. Try again in a moment.';
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return 'I could not reach Claude. Check your internet connection.';
  }
  if (err instanceof Anthropic.APIError) {
    return `Claude returned an error, status ${err.status ?? 'unknown'}.`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/api key|apiKey|credentials|auth/i.test(msg)) {
    return 'I need a Claude API key. Add one in Voice Buddy settings.';
  }
  return 'Something went wrong talking to Claude.';
}
