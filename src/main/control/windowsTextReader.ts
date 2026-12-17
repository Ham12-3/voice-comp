// Windows: on-device text reading for the safety check, with the OCR engine
// built into Windows 10 and 11 (Windows.Media.Ocr). One PowerShell process
// stays running so each check skips PowerShell's start-up time: we write one
// base64 PNG per line and it answers one JSON line. Images never touch disk.
//
// If anything goes wrong the check gives up and the safety gate falls back
// to Claude's own words, as it does when no reader is available.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createLogger } from '../logger';
import type { TextBox, TextReader } from './textReader';

const log = createLogger('text-reader-win');

const OCR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1'
})[0]
function Await($op, [Type]$type) {
  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $null = $t.Wait(-1)
  $t.Result
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
[Console]::Out.WriteLine('READY')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $bytes = [Convert]::FromBase64String($line)
    $ms = New-Object System.IO.MemoryStream(, $bytes)
    $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
    $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
    $out = @()
    foreach ($l in $res.Lines) {
      $x0 = [double]::MaxValue; $y0 = [double]::MaxValue; $x1 = 0; $y1 = 0
      foreach ($w in $l.Words) {
        $r = $w.BoundingRect
        if ($r.X -lt $x0) { $x0 = $r.X }; if ($r.Y -lt $y0) { $y0 = $r.Y }
        if ($r.X + $r.Width -gt $x1) { $x1 = $r.X + $r.Width }; if ($r.Y + $r.Height -gt $y1) { $y1 = $r.Y + $r.Height }
      }
      $out += , @($l.Text, $x0, $y0, ($x1 - $x0), ($y1 - $y0))
    }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject @($out) -Compress -Depth 3))
  } catch {
    [Console]::Out.WriteLine('ERR ' + $_.Exception.Message.Replace([Environment]::NewLine, ' '))
  }
}
`;

interface Pending {
  resolve(line: string): void;
  reject(err: Error): void;
}

export class WindowsTextReader implements TextReader {
  private child: ChildProcessWithoutNullStreams | undefined;
  private ready: Promise<void> | undefined;
  private buffer = '';
  private readonly queue: Pending[] = [];
  private failures = 0;

  async read(png: Buffer, _size: { width: number; height: number }, timeoutMs: number): Promise<TextBox[]> {
    if (this.failures >= 3) throw new Error('Windows text recognition is unavailable');
    await this.start(timeoutMs);
    const line = await this.request(png.toString('base64'), timeoutMs);
    if (line.startsWith('ERR ')) throw new Error(`Windows text recognition: ${line.slice(4)}`);
    const rows = JSON.parse(line) as Array<[string, number, number, number, number]>;
    return rows.map(([text, x, y, width, height]) => ({ text, x, y, width, height }));
  }

  /** Starts PowerShell and loads the OCR engine in the background. */
  warm(): void {
    const t0 = Date.now();
    this.start(60_000).then(
      () => log.info('text recognition ready', { ms: Date.now() - t0 }),
      (err: unknown) => log.warn('text recognition warm-up failed', { err: String(err) }),
    );
  }

  stop(): void {
    this.child?.kill();
    this.child = undefined;
    this.ready = undefined;
  }

  private start(timeoutMs: number): Promise<void> {
    if (this.ready) return this.ready;
    // The script goes in as -EncodedCommand (UTF-16LE base64), so stdin
    // carries only images and nothing is ever parsed as PowerShell code.
    const encoded = Buffer.from(OCR_SCRIPT, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
    });
    this.child = child;
    this.buffer = '';
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-500)));
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error('Windows text recognition took too long to start'));
        reject(new Error('start timed out'));
      }, Math.max(timeoutMs, 20_000));
      // The first line is READY; later lines answer requests in order.
      this.queue.unshift({
        resolve: (line) => {
          clearTimeout(timer);
          if (line === 'READY') resolve();
          else reject(new Error(line));
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });
    child.stdout.on('data', (d: Buffer) => {
      this.buffer += d.toString();
      let i: number;
      while ((i = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, i).trim();
        this.buffer = this.buffer.slice(i + 1);
        if (line) this.queue.shift()?.resolve(line);
      }
    });
    child.on('error', (err) => this.fail(err));
    child.on('close', (code) => this.fail(new Error(`PowerShell exited (${code}): ${stderr.trim().slice(0, 200)}`)));
    return this.ready;
  }

  private request(b64: string, timeoutMs: number): Promise<string> {
    const child = this.child;
    if (!child) return Promise.reject(new Error('not running'));
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        // A late answer would be read as the next one's: restart instead.
        this.fail(new Error(`text recognition timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.queue.push({
        resolve: (line) => {
          clearTimeout(timer);
          resolve(line);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      child.stdin.write(`${b64}\n`);
    });
  }

  private fail(err: Error): void {
    if (!this.child) return;
    this.failures++;
    log.warn('text recognition stopped', { err: err.message, failures: this.failures });
    const child = this.child;
    this.child = undefined;
    this.ready = undefined;
    child.kill();
    for (const p of this.queue.splice(0)) p.reject(err);
  }
}
