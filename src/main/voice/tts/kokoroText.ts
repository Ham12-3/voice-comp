// Gets text ready for Kokoro. sherpa-onnx 2.x reads pronunciations only from
// Kokoro's word lists, and silently skips anything not in them: digits, and
// words such as "Gmail" or "TextEdit". So, before speaking:
// - numbers become words ("108" -> "one hundred eight");
// - an unknown word is split into known words ("TextEdit" -> "Text Edit",
//   "Deepgram" -> "deep gram", "Gmail" -> "g mail"), or else spelled out.
// Captions still show the original text.

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['', 'thousand', 'million', 'billion', 'trillion'];
const ORDINAL: Record<string, string> = {
  one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth',
};

function under1000(n: number): string[] {
  const out: string[] = [];
  if (n >= 100) {
    out.push(ONES[Math.floor(n / 100)]!, 'hundred');
    n %= 100;
  }
  if (n >= 20) {
    out.push(TENS[Math.floor(n / 10)]!);
    if (n % 10) out.push(ONES[n % 10]!);
  } else if (n > 0) {
    out.push(ONES[n]!);
  }
  return out;
}

/** 108 -> "one hundred eight". Whole numbers up to the trillions. */
export function numberToWords(n: number): string {
  if (!Number.isSafeInteger(n)) return digitsToWords(String(n));
  if (n < 0) return `minus ${numberToWords(-n)}`;
  if (n === 0) return 'zero';
  const parts: string[] = [];
  for (let scale = 0; n > 0 && scale < SCALES.length; scale++) {
    const chunk = n % 1000;
    if (chunk) parts.unshift([...under1000(chunk), SCALES[scale]!].filter(Boolean).join(' '));
    n = Math.floor(n / 1000);
  }
  return parts.join(' ');
}

function digitsToWords(d: string): string {
  return [...d].filter((c) => /\d/.test(c)).map((c) => ONES[Number(c)]).join(' ');
}

function ordinalWords(n: number): string {
  const words = numberToWords(n).split(' ');
  const last = words.pop()!;
  const ord = ORDINAL[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return [...words, ord].join(' ');
}

/** Turns numbers, money, percentages, times and ordinals into words. */
export function speakNumbers(text: string): string {
  return (
    text
      // $12.50 -> 12 dollars 50
      .replace(/\$(\d[\d,]*)(?:\.(\d{2}))?\b/g, (_, d: string, c?: string) => `${d} dollars${c && c !== '00' ? ` ${Number(c)} cents` : ''}`)
      // 10:30 -> ten thirty, 9:05 -> nine oh five, 3:00 -> three o'clock
      .replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h: string, m: string) => {
        const mm = Number(m);
        const hw = numberToWords(Number(h));
        if (mm === 0) return `${hw} o'clock`;
        return mm < 10 ? `${hw} oh ${ONES[mm]}` : `${hw} ${numberToWords(mm)}`;
      })
      // 1st, 22nd, 3rd, 4th
      .replace(/\b(\d+)(st|nd|rd|th)\b/gi, (_, d: string) => ordinalWords(Number(d)))
      // 3/4 -> three over four
      .replace(/\b(\d+)\/(\d+)\b/g, (_, a: string, b: string) => `${numberToWords(Number(a))} over ${numberToWords(Number(b))}`)
      // 50% -> 50 percent
      .replace(/(\d)\s*%/g, '$1 percent')
      // 3.14 -> three point one four; 1,234 -> one thousand two hundred thirty four
      .replace(/\d[\d,]*(?:\.\d+)?/g, (m: string) => {
        const [whole, frac] = m.split('.');
        const digits = whole!.replace(/,/g, '');
        // Long digit strings (phone numbers, codes) read digit by digit.
        const w = digits.length > 12 || (digits.length > 1 && digits.startsWith('0')) ? digitsToWords(digits) : numberToWords(Number(digits));
        return frac ? `${w} point ${digitsToWords(frac)}` : w;
      })
      .replace(/(\w)\s*&\s*(\w)/g, '$1 and $2')
      .replace(/\s\+\s/g, ' plus ')
      .replace(/@/g, ' at ')
  );
}

/**
 * Splits an unknown word into the fewest known pieces; single letters are
 * allowed but cost more, so "xyzzq" is spelled and "Deepgram" is "deep gram".
 */
export function segmentWord(word: string, known: (w: string) => boolean): string[] {
  const w = word.toLowerCase();
  const n = w.length;
  if (n > 40) return [...w];
  const best: Array<{ cost: number; parts: string[] } | undefined> = [{ cost: 0, parts: [] }];
  for (let end = 1; end <= n; end++) {
    for (let start = Math.max(0, end - 20); start < end; start++) {
      const prev = best[start];
      if (!prev) continue;
      const piece = w.slice(start, end);
      const len = piece.length;
      let cost: number | undefined;
      if (len === 1) cost = 2.5;
      else if (known(piece)) cost = len === 2 ? 2 : 1;
      if (cost === undefined) continue;
      const total = prev.cost + cost;
      if (!best[end] || total < best[end]!.cost) best[end] = { cost: total, parts: [...prev.parts, piece] };
    }
  }
  return best[n]?.parts ?? [...w];
}

/** Rewrites words Kokoro does not know into ones it does. */
/**
 * Kokoro's tokenizer splits words on spaces and only knows plain sentence
 * punctuation, so a quote or bracket stuck to a word ('"best') makes it skip
 * the word. Keep letters, digits, apostrophes and , . ! ?; pauses become
 * commas and anything else a space.
 */
export function cleanPunctuation(text: string): string {
  return text
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/(^|[^A-Za-z])'|'(?![A-Za-z])/g, '$1 ')
    .replace(/\s*(?:[:;\u2013\u2014]|\s-\s|\.{3}|\u2026)\s*/g, ', ')
    .replace(/[^A-Za-z0-9',.!?\s]/g, ' ')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/,(\s*,)+/g, ',')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function prepareForKokoro(text: string, known: (w: string) => boolean): string {
  return cleanPunctuation(speakNumbers(text)).replace(/[A-Za-z]+(?:'[A-Za-z]+)?/g, (word) => {
    if (known(word.toLowerCase())) return word;
    // Short all-capital words (API, URL) are said letter by letter.
    if (/^[A-Z]{2,4}$/.test(word)) return [...word.toLowerCase()].join(' ');
    // camelCase and PascalCase: TextEdit -> Text Edit, iPhone -> i Phone.
    const camel = word.split(/(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
    if (camel.length > 1) return camel.map((p) => prepareForKokoro(p, known)).join(' ');
    const base = word.replace(/'[A-Za-z]+$/, '');
    if (base !== word && known(base.toLowerCase())) return word;
    return segmentWord(base, known).join(' ');
  });
}
