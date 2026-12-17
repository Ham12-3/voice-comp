import { describe, expect, it } from 'vitest';
import { numberToWords, prepareForKokoro, segmentWord, speakNumbers, cleanPunctuation } from '../src/main/voice/tts/kokoroText';

const LEX = new Set(
  'open text edit deep gram and then mail now the on your running mac phone check it costs about of price twelve dollars times nine is a b c d e f g h i j k l m n o p q r s t u v w x y z its'.split(' '),
);
const known = (w: string) => LEX.has(w);

describe('numberToWords', () => {
  it.each([
    [0, 'zero'],
    [7, 'seven'],
    [19, 'nineteen'],
    [40, 'forty'],
    [108, 'one hundred eight'],
    [1000, 'one thousand'],
    [2026, 'two thousand twenty six'],
    [1_234_567, 'one million two hundred thirty four thousand five hundred sixty seven'],
    [-5, 'minus five'],
  ])('%d', (n, words) => expect(numberToWords(n)).toBe(words));
});

describe('speakNumbers', () => {
  it.each([
    ['Twelve times nine is 108.', 'Twelve times nine is one hundred eight.'],
    ['It costs $12.50.', 'It costs twelve dollars fifty cents.'],
    ['It costs $5.', 'It costs five dollars.'],
    ['Meet at 10:30 or 9:05 or 3:00.', "Meet at ten thirty or nine oh five or three o'clock."],
    ['The 1st, 2nd, 3rd, 12th and 21st.', 'The first, second, third, twelfth and twenty first.'],
    ['About 3/4 done, 50% left.', 'About three over four done, fifty percent left.'],
    ['Pi is 3.14 and 1,234 is big.', 'Pi is three point one four and one thousand two hundred thirty four is big.'],
    ['Code 0042.', 'Code zero zero four two.'],
    ['Salt & pepper', 'Salt and pepper'],
  ])('%s', (input, out) => expect(speakNumbers(input)).toBe(out));
});

describe('segmentWord', () => {
  it('prefers whole known words', () => {
    expect(segmentWord('Deepgram', known)).toEqual(['deep', 'gram']);
    expect(segmentWord('Gmail', known)).toEqual(['g', 'mail']);
  });
  it('spells what it cannot split', () => {
    expect(segmentWord('xyzzq', known)).toEqual(['x', 'y', 'z', 'z', 'q']);
  });
});

describe('prepareForKokoro', () => {
  it('leaves known words alone', () => {
    expect(prepareForKokoro('Open the mail now.', known)).toBe('Open the mail now.');
  });
  it('splits camelCase and unknown words, and spells short capitals', () => {
    expect(prepareForKokoro('Open TextEdit.', known)).toBe('Open Text Edit.');
    expect(prepareForKokoro('Check Gmail on your iPhone.', known)).toBe('Check g mail on your i Phone.');
    expect(prepareForKokoro('Check the API.', known)).toBe('Check the a p i.');
  });
  it('turns numbers into words first', () => {
    expect(prepareForKokoro('It costs $12.', known)).toBe('It costs twelve dollars.');
  });
});

describe('cleanPunctuation', () => {
  it('drops quotes and brackets stuck to words, keeps sentence punctuation', () => {
    expect(cleanPunctuation('It is the "best" pub in London.')).toBe('It is the best pub in London.');
    expect(cleanPunctuation('Click “Save” (top right).')).toBe('Click Save top right.');
    expect(cleanPunctuation("It's the user’s file, isn't it?")).toBe("It's the user's file, isn't it?");
    expect(cleanPunctuation("the 'Wallpaper' item")).toBe('the Wallpaper item');
    expect(cleanPunctuation('Two things: first — this; then that…')).toBe('Two things, first, this, then that,');
    expect(cleanPunctuation('a well-known *bold* tip / note')).toBe('a well known bold tip note');
  });
});
