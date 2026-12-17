// Pure bookkeeping for Deepgram Flux TurnInfo events (unit tested).
//
// A push-to-talk press can contain several Flux "turns" if you pause. We keep
// the finished turns and the current one, and join them.

export interface TurnInfo {
  event: 'Update' | 'StartOfTurn' | 'EagerEndOfTurn' | 'TurnResumed' | 'EndOfTurn' | string;
  turn_index: number;
  transcript: string;
}

export class FluxTranscript {
  private readonly finished = new Map<number, string>();
  private current = { index: -1, text: '' };

  apply(info: TurnInfo): void {
    const text = (info.transcript ?? '').trim();
    if (info.event === 'EndOfTurn') {
      this.finished.set(info.turn_index, text);
      if (this.current.index === info.turn_index) this.current = { index: -1, text: '' };
      return;
    }
    if (this.finished.has(info.turn_index)) return;
    this.current = { index: info.turn_index, text };
  }

  get text(): string {
    const parts = [...this.finished.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
    if (this.current.index >= 0 && this.current.text) parts.push(this.current.text);
    return parts.filter(Boolean).join(' ').trim();
  }

  /** True when no turn is in progress (everything heard is final). */
  get settled(): boolean {
    return this.current.index < 0;
  }
}
