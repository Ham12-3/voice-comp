// Splits streaming model text into speakable pieces so TTS can start on the
// first sentence while the rest is still generating (unit tested).
//
// Rules: split after . ! ? (followed by space) or a newline. If a sentence
// runs past maxWords, split at a comma or similar after half of it, or hard
// split at 1.5x maxWords. Never split inside an unfinished [POINT...] tag or
// inside a number like 3.5.

import { toSpeech } from './speechText';

const ABBREVIATIONS = new Set(['e.g.', 'i.e.', 'mr.', 'mrs.', 'ms.', 'dr.', 'vs.', 'etc.', 'st.']);

export class SentenceChunker {
  private buffer = '';

  constructor(private readonly maxWords = 12) {}

  /** Add streamed text; returns any complete pieces, already cleaned for speech. */
  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];
    for (;;) {
      const cut = this.findCut();
      if (cut < 0) break;
      const piece = toSpeech(this.buffer.slice(0, cut));
      this.buffer = this.buffer.slice(cut);
      if (piece) out.push(piece);
    }
    return out;
  }

  /** True while part of a sentence is waiting for its end. */
  get hasPendingText(): boolean {
    return this.buffer.trim().length > 0;
  }

  /** End of stream: returns whatever is left. */
  flush(): string[] {
    const piece = toSpeech(this.buffer);
    this.buffer = '';
    return piece ? [piece] : [];
  }

  private findCut(): number {
    const text = this.buffer;
    // Only look before an unclosed '[' (a tag still streaming in).
    const open = text.lastIndexOf('[');
    const limit = open > text.lastIndexOf(']') ? open : text.length;

    for (let i = 0; i < limit; i++) {
      const ch = text[i];
      if (ch === '\n') {
        if (text.slice(0, i).trim()) return i + 1;
        continue;
      }
      if (ch !== '.' && ch !== '!' && ch !== '?') continue;
      // Need to see the next character to know the sentence really ended.
      if (i + 1 >= text.length) break;
      let j = i + 1;
      while (j < text.length && /[.!?"')\]]/.test(text[j] ?? '')) j++;
      if (j >= text.length) break;
      if (!/\s/.test(text[j] ?? '')) continue; // "3.5", "example.com"
      if (ch === '.' && this.isAbbreviation(text, i)) continue;
      return j;
    }

    return this.longSentenceCut(text.slice(0, limit));
  }

  private isAbbreviation(text: string, dotIndex: number): boolean {
    const start = text.lastIndexOf(' ', dotIndex) + 1;
    return ABBREVIATIONS.has(text.slice(start, dotIndex + 1).toLowerCase());
  }

  private longSentenceCut(text: string): number {
    const words = [...text.matchAll(/\S+\s+/g)];
    if (words.length <= this.maxWords) return -1;
    const half = Math.floor(this.maxWords / 2);
    // Prefer a natural pause after half the budget.
    for (let w = words.length - 1; w >= half; w--) {
      const m = words[w]!;
      if (/[,;:—-]\s+$/.test(m[0]) && w < this.maxWords * 1.5) {
        return m.index! + m[0].length;
      }
    }
    if (words.length >= Math.ceil(this.maxWords * 1.5)) {
      const m = words[this.maxWords - 1]!;
      return m.index! + m[0].length;
    }
    return -1;
  }
}
