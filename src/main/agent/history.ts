// Text conversation history, trimmed to the last N exchanges (unit tested).

export interface Turn {
  user: string;
  assistant: string;
}

export type ChatMessage = { role: 'user' | 'assistant'; content: string };

export class ChatHistory {
  private turns: Turn[] = [];

  constructor(private readonly maxTurns: number) {}

  add(turn: Turn): void {
    if (!turn.user.trim()) return;
    this.turns.push(turn);
    if (this.turns.length > this.maxTurns) this.turns.splice(0, this.turns.length - this.maxTurns);
  }

  /** Prior turns as alternating messages, ready to prepend to a new question. */
  messages(): ChatMessage[] {
    const out: ChatMessage[] = [];
    for (const t of this.turns) {
      out.push({ role: 'user', content: t.user });
      // An empty reply (interrupted before any audio) still needs a placeholder
      // so roles keep alternating.
      out.push({ role: 'assistant', content: t.assistant.trim() || '(interrupted before answering)' });
    }
    return out;
  }

  clear(): void {
    this.turns = [];
  }

  get length(): number {
    return this.turns.length;
  }
}
