// Reads text from a small image on this computer, for the safety check
// ("is the agent about to click Send?"). macOS: the Vision framework through
// JavaScript for Automation. The image goes over stdin and never touches the
// disk. Windows (M6) will use Windows.Media.Ocr.

import { spawn } from 'node:child_process';
import { createLogger } from '../logger';

const log = createLogger('text-reader');

export interface TextBox {
  text: string;
  /** In the image's pixels, origin top left. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextReader {
  read(png: Buffer, size: { width: number; height: number }, timeoutMs: number): Promise<TextBox[]>;
}

// Accurate recognition: about 100 ms on a small crop once the model is
// loaded. The very first call loads it (tens of seconds), so warm() runs at
// startup.
const VISION_SCRIPT = `
ObjC.import('Foundation');
ObjC.import('Vision');
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const b64 = $.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding);
  const data = $.NSData.alloc.initWithBase64EncodedStringOptions(b64, $.NSDataBase64DecodingIgnoreUnknownCharacters);
  const req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = 0;
  req.usesLanguageCorrection = true;
  const handler = $.VNImageRequestHandler.alloc.initWithDataOptions(data, $({}));
  handler.performRequestsError($([req]), null);
  const out = [];
  const results = req.results;
  for (let i = 0; i < results.count; i++) {
    const o = results.objectAtIndex(i);
    const b = o.boundingBox;
    out.push([o.topCandidates(1).objectAtIndex(0).string.js, b.origin.x, b.origin.y, b.size.width, b.size.height]);
  }
  return JSON.stringify(out);
}`;

export class VisionTextReader implements TextReader {
  async read(png: Buffer, size: { width: number; height: number }, timeoutMs: number): Promise<TextBox[]> {
    const raw = await runScript(png.toString('base64'), timeoutMs);
    const rows = JSON.parse(raw) as Array<[string, number, number, number, number]>;
    // Vision boxes are normalised with the origin at the bottom left.
    return rows.map(([text, bx, by, bw, bh]) => ({
      text,
      x: bx * size.width,
      y: (1 - by - bh) * size.height,
      width: bw * size.width,
      height: bh * size.height,
    }));
  }

  /** Loads the recognition model in the background so the first check is fast. */
  warm(png: Buffer): void {
    const t0 = Date.now();
    runScript(png.toString('base64'), 120_000).then(
      () => log.info('text recognition ready', { ms: Date.now() - t0 }),
      (err: unknown) => log.warn('text recognition warm-up failed', { err: String(err) }),
    );
  }
}

function runScript(stdin: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('osascript', ['-l', 'JavaScript', '-e', VISION_SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`text recognition timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim() || '[]');
      else reject(new Error(`text recognition failed (${code}): ${err.trim().slice(0, 200)}`));
    });
    child.stdin.end(stdin);
  });
}
