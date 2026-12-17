import { describe, expect, it } from 'vitest';
import { SentenceChunker } from '../src/main/voice/sentenceChunker';
import { toSpeech } from '../src/main/voice/speechText';

function feed(chunker: SentenceChunker, deltas: string[]): string[] {
  const out: string[] = [];
  for (const d of deltas) out.push(...chunker.push(d));
  out.push(...chunker.flush());
  return out;
}

describe('SentenceChunker', () => {
  it('splits on sentence ends across deltas', () => {
    const c = new SentenceChunker();
    expect(feed(c, ['12 times 9 is ', '108. Anything', ' else? Sure!'])).toEqual([
      '12 times 9 is 108.',
      'Anything else?',
      'Sure!',
    ]);
  });

  it('emits a sentence as soon as the next character confirms it ended', () => {
    const c = new SentenceChunker();
    expect(c.push('It is 108.')).toEqual([]);
    expect(c.push(' More')).toEqual(['It is 108.']);
  });

  it('does not split decimals, domains or abbreviations', () => {
    const c = new SentenceChunker();
    expect(feed(c, ['Pi is about 3.14 and see example.com for more, e.g. this. Done.'])).toEqual([
      'Pi is about 3.14 and see example.com for more, e.g. this.',
      'Done.',
    ]);
  });

  it('splits long sentences at a natural pause', () => {
    const c = new SentenceChunker(12);
    const out = feed(c, [
      'First open the settings app on your computer, then find the display section and pick a new wallpaper there ',
    ]);
    expect(out[0]).toBe('First open the settings app on your computer,');
    expect(out.length).toBeGreaterThan(1);
  });

  it('hard-splits very long sentences with no pause', () => {
    const c = new SentenceChunker(4);
    const out = c.push('one two three four five six seven eight nine ');
    expect(out[0]).toBe('one two three four');
  });

  it('never splits inside a streaming POINT tag and strips it', () => {
    const c = new SentenceChunker();
    expect(c.push('Click here. [POINT:12.5')).toEqual(['Click here.']);
    expect(feed(c, [',40:Save button] Then wait.'])).toEqual(['Then wait.']);
  });

  it('splits on newlines and drops empty pieces', () => {
    const c = new SentenceChunker();
    expect(feed(c, ['\n\nFirst line\nSecond line'])).toEqual(['First line', 'Second line']);
  });
});

describe('toSpeech', () => {
  it('removes point tags and markdown', () => {
    expect(toSpeech('**Open** the `Settings` app [POINT:10,20:Settings] now.')).toBe(
      'Open the Settings app now.',
    );
    expect(toSpeech('## Steps\n- First\n2. Second')).toBe('Steps First Second');
    expect(toSpeech('See [the docs](https://x.y) _here_.')).toBe('See the docs here.');
  });

  it('keeps ordinary punctuation and numbers', () => {
    expect(toSpeech('It costs $5.50, roughly 3-4 hours.')).toBe('It costs $5.50, roughly 3-4 hours.');
  });
});
