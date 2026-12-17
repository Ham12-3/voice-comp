// Claude via the official SDK, streaming. Text in, text deltas out.
//
// Credentials: the key saved in settings; otherwise the SDK's own lookup
// (ANTHROPIC_API_KEY, or an `ant auth login` profile in development).

import Anthropic from '@anthropic-ai/sdk';
import { Agent } from 'undici';
import { config } from '../config';
import { createLogger } from '../logger';
import type { ChatMessage } from './history';

const log = createLogger('claude');
/** Re-warm if the connection has been idle this long. */
const WARM_EVERY_MS = 20_000;

/**
 * Node's fetch closes an idle connection after 4 s, so a connection warmed on
 * hotkey down was gone if you talked for longer. Measured: with 60 s the API
 * keeps the connection for at least 30 s idle. Same undici major as
 * Electron's built-in fetch.
 */
const keepAlive = new Agent({ keepAliveTimeout: 60_000, keepAliveMaxTimeout: 600_000 });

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
  /** Several screenshots (one per screen), each after its label. Used instead of image. */
  images?: Array<ImageInput & { label: string }>;
  /** Overrides config.llm.guideModel (used by the pointing test). */
  model?: string;
  /** Overrides config.llm.thinking (used by the speed test). */
  thinking?: GuideThinking;
  signal: AbortSignal;
  onText(delta: string): void;
}

export interface StreamResult {
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

/** Do mode's own tool: Claude asks before risky steps (spec section 11). */
export const CONFIRM_TOOL_DEF: Anthropic.Tool = {
  name: 'request_confirmation',
  description:
    'Ask the user to approve a step before you take it. Required before sending, posting, deleting, buying, paying, submitting a form, accepting terms, or changing system or security settings. The app reads the summary out loud and waits for the user. The result says whether they approved and what they said.',
  input_schema: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description: 'One short spoken sentence saying exactly what you are about to do, e.g. "Send the email to Sam with the subject Test".',
      },
    },
    required: ['summary'],
    additionalProperties: false,
  },
  strict: true,
};

export type ThinkingMode = 'between_tools' | 'adaptive' | 'disabled';
export type GuideThinking = 'off' | 'adaptive';

/**
 * The thinking setting for a model. "off" is `disabled` on Haiku 5.5, but
 * Sonnet 5.5 rejects that and takes `between_tools`, and Opus 5.5 cannot turn
 * thinking off at all (omit it and keep effort low).
 */
export function thinkingParam(model: string, mode: GuideThinking): Anthropic.ThinkingConfigParam | undefined {
  if (mode === 'adaptive') return { type: 'adaptive' };
  if (model.startsWith('claude-sonnet-5-5')) return { type: 'between_tools' };
  if (model.startsWith('claude-opus-5-5') || model.startsWith('claude-fable')) return undefined;
  return { type: 'disabled' };
}

export interface AgentStepOptions {
  model: string;
  effort: 'low' | 'medium' | 'high';
  thinking: ThinkingMode;
  maxTokens: number;
  system: string;
  /** The whole task so far. Never edited, only appended to (preserved thinking). */
  messages: Anthropic.MessageParam[];
  signal: AbortSignal;
  /** Spoken narration: text, and the progress notes between_tools returns as thinking text. */
  onText(delta: string): void;
  /** A text or thinking block ended: a good place to flush speech. */
  onBlockEnd?(): void;
  /** Extra tools for this task (switch_display with several screens). Fixed for a task. */
  tools?: Anthropic.Tool[];
}

export interface AgentStepResult {
  content: Anthropic.ContentBlock[];
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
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
    const model = opts.model ?? config.llm.guideModel;
    const thinking = thinkingParam(model, opts.thinking ?? config.llm.thinking);
    this.lastWarm = Date.now();
    const stream = this.get().messages.stream(
      {
        model,
        max_tokens: config.llm.maxTokens,
        output_config: { effort: config.llm.effort },
        ...(thinking ? { thinking } : {}),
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

  /** One Do mode turn: Claude sees the history and answers with narration and actions. */
  async agentStep(opts: AgentStepOptions): Promise<AgentStepResult> {
    const thinking: Anthropic.ThinkingConfigParam =
      opts.thinking === 'between_tools'
        ? { type: 'between_tools' }
        : opts.thinking === 'disabled'
          ? { type: 'disabled' }
          : { type: 'adaptive' };
    this.lastWarm = Date.now();
    const stream = this.get().messages.stream(
      {
        model: opts.model,
        max_tokens: opts.maxTokens,
        output_config: { effort: opts.effort },
        thinking,
        // The cache breakpoint on the system prompt covers the toolset before it.
        system: [{ type: 'text', text: opts.system, cache_control: { type: 'ephemeral' } }],
        // The tool list never changes during a task (changing it breaks the cache).
        tools: [{ type: 'computer_toolset_20260801' }, CONFIRM_TOOL_DEF, ...(opts.tools ?? [])],
        messages: withCacheMarkers(opts.messages),
      },
      { signal: opts.signal },
    );
    for await (const event of stream) {
      if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') opts.onText(event.delta.text);
        else if (event.delta.type === 'thinking_delta' && event.delta.thinking) opts.onText(event.delta.thinking);
      } else if (event.type === 'content_block_stop') {
        opts.onBlockEnd?.();
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === 'refusal') log.warn('refusal', { details: final.stop_details });
    return {
      content: final.content,
      stopReason: final.stop_reason,
      inputTokens: final.usage.input_tokens,
      outputTokens: final.usage.output_tokens,
      cacheReadTokens: final.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: final.usage.cache_creation_input_tokens ?? 0,
    };
  }

  private get(): Anthropic {
    const key = this.getKey();
    if (!this.client || key !== this.clientKey) {
      const fetchOptions = { dispatcher: keepAlive } as Anthropic.RequestOptions['fetchOptions'];
      this.client = key ? new Anthropic({ apiKey: key, fetchOptions }) : new Anthropic({ fetchOptions });
      this.clientKey = key;
    }
    return this.client;
  }
}

/**
 * Cache breakpoints on the last block of the latest three user messages
 * (plus the one on the system prompt: four in all, the API's limit). They
 * advance each turn; the messages themselves are not changed.
 */
export function withCacheMarkers(messages: Anthropic.MessageParam[], count = 3): Anthropic.MessageParam[] {
  const out = messages.slice();
  let marked = 0;
  for (let i = out.length - 1; i >= 0 && marked < count; i--) {
    const m = out[i]!;
    if (m.role !== 'user' || typeof m.content === 'string' || m.content.length === 0) continue;
    const blocks = m.content.slice();
    const last = blocks[blocks.length - 1]!;
    if (last.type !== 'text' && last.type !== 'image' && last.type !== 'tool_result') continue;
    blocks[blocks.length - 1] = { ...last, cache_control: { type: 'ephemeral' } };
    out[i] = { ...m, content: blocks };
    marked++;
  }
  return out;
}

function userContent(opts: StreamOptions): string | Anthropic.ContentBlockParam[] {
  if (opts.images?.length) {
    return [
      ...opts.images.flatMap((img): Anthropic.ContentBlockParam[] => [
        { type: 'text', text: img.label },
        { type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data.toString('base64') } },
      ]),
      { type: 'text', text: opts.user },
    ];
  }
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
