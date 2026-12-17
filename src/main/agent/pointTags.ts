// Streaming parser for [POINT:x,y:label] tags in Claude's reply (unit tested).
// Text and points come out in order, so a point can be tied to the sentence
// it follows. Partial tags are held back until they complete, and never
// reach the speech text.

export type Segment =
  | { type: 'text'; text: string }
  | { type: 'point'; x: number; y: number; label: string; screen?: number };

const OPEN = '[POINT:';
/** A "[POINT:" that has not closed after this many characters is just text. */
const MAX_TAG = 120;

export class PointTagParser {
  private buf = '';

  push(delta: string): Segment[] {
    this.buf += delta;
    return this.drain(false);
  }

  /** End of stream: an unfinished tag is dropped, other text is returned. */
  flush(): Segment[] {
    return this.drain(true);
  }

  private drain(final: boolean): Segment[] {
    const out: Segment[] = [];
    const text = (t: string) => {
      if (!t) return;
      const last = out[out.length - 1];
      if (last?.type === 'text') last.text += t;
      else out.push({ type: 'text', text: t });
    };

    for (;;) {
      const i = this.buf.indexOf('[');
      if (i < 0) {
        text(this.buf);
        this.buf = '';
        break;
      }
      text(this.buf.slice(0, i));
      const rest = this.buf.slice(i);
      const head = rest.slice(0, OPEN.length).toUpperCase();

      if (!OPEN.startsWith(head)) {
        // An ordinary bracket.
        text('[');
        this.buf = rest.slice(1);
        continue;
      }
      if (head.length < OPEN.length) {
        // Could still become "[POINT:".
        this.buf = final ? '' : rest;
        if (final) text(rest);
        break;
      }
      const close = rest.indexOf(']');
      if (close < 0) {
        if (rest.length > MAX_TAG) {
          text('[');
          this.buf = rest.slice(1);
          continue;
        }
        // Wait for the rest of the tag; drop it if the stream ends.
        this.buf = final ? '' : rest;
        break;
      }
      const point = parseTag(rest.slice(OPEN.length, close));
      if (point) out.push(point);
      this.buf = rest.slice(close + 1);
    }
    return out;
  }
}

/** The inside of a tag: "x,y:label", optionally ending ":screen1". */
export function parseTag(inner: string): Extract<Segment, { type: 'point' }> | undefined {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*(?::(.*))?$/s.exec(inner);
  if (!m) return undefined; // for example [POINT:none]
  const rest = m[3] ?? '';
  // The screen goes last ("label:screen2"); a bare "screen2" label is a screen too.
  const sm = /(?:^|:)\s*screen\s*(\d+)\s*$/i.exec(rest);
  const label = (sm ? rest.slice(0, sm.index) : rest).trim();
  const point: Extract<Segment, { type: 'point' }> = { type: 'point', x: Number(m[1]), y: Number(m[2]), label };
  if (sm) point.screen = Number(sm[1]);
  return point;
}
