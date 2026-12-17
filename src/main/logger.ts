// Minimal logger: console plus a text file in logs/. Timings (timings.jsonl)
// arrive in M1.

import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

type Level = 'debug' | 'info' | 'warn' | 'error';

let logDir: string | undefined;

export function initLogger(dir: string): void {
  logDir = dir;
  void mkdir(dir, { recursive: true }).catch(() => undefined);
}

function write(level: Level, scope: string, msg: string, data?: unknown): void {
  const line = `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${msg}${
    data === undefined ? '' : ' ' + safeJson(data)
  }`;
  const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  out(line);
  if (logDir) void appendFile(join(logDir, 'app.log'), line + '\n').catch(() => undefined);
}

function safeJson(data: unknown): string {
  try {
    return JSON.stringify(data);
  } catch {
    return String(data);
  }
}

export function createLogger(scope: string) {
  return {
    debug: (msg: string, data?: unknown) => write('debug', scope, msg, data),
    info: (msg: string, data?: unknown) => write('info', scope, msg, data),
    warn: (msg: string, data?: unknown) => write('warn', scope, msg, data),
    error: (msg: string, data?: unknown) => write('error', scope, msg, data),
  };
}
