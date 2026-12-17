// Global push-to-talk via uiohook-napi (Electron's globalShortcut cannot see
// key release). Wrapped so the native hook can be swapped later.
//
// macOS: the hook needs Accessibility (and possibly Input Monitoring), so it
// only starts once Accessibility is granted, re-checking every 2 s.

import { systemPreferences } from 'electron';
import { EventEmitter } from 'node:events';
import { uIOhook, UiohookKey } from 'uiohook-napi';
import { config } from '../config';
import { createLogger } from '../logger';
import { PushToTalkDetector, type HotkeyEvent } from './detector';

const log = createLogger('hotkeys');

export interface HotkeyService {
  on(event: HotkeyEvent, listener: () => void): this;
  /** Any other key the user presses (Do mode's takeover check). */
  on(event: 'otherKey', listener: () => void): this;
  /** Return or Enter on its own (approves a pending confirmation). */
  on(event: 'enter', listener: () => void): this;
  readonly running: boolean;
  start(): void;
  stop(): void;
}

class UiohookHotkeys extends EventEmitter implements HotkeyService {
  private started = false;
  private waitTimer: NodeJS.Timeout | undefined;
  private readonly detector = new PushToTalkDetector(
    {
      codes: {
        ctrl: [UiohookKey.Ctrl, UiohookKey.CtrlRight],
        alt: [UiohookKey.Alt, UiohookKey.AltRight],
        escape: UiohookKey.Escape,
        ignorable: [UiohookKey.Shift, UiohookKey.ShiftRight],
      },
      minHoldMs: config.hotkey.minHoldMs,
      escapeTwiceWindowMs: config.hotkey.escapeTwiceWindowMs,
    },
    (e) => {
      log.debug(e);
      this.emit(e);
    },
  );

  get running(): boolean {
    return this.started;
  }

  start(): void {
    if (this.started || this.waitTimer) return;
    if (!this.canHook()) {
      log.info('waiting for Accessibility before starting the hotkey hook');
      this.waitTimer = setInterval(() => {
        if (!this.canHook()) return;
        clearInterval(this.waitTimer);
        this.waitTimer = undefined;
        this.startHook();
      }, 2000);
      return;
    }
    this.startHook();
  }

  stop(): void {
    if (this.waitTimer) clearInterval(this.waitTimer);
    this.waitTimer = undefined;
    if (!this.started) return;
    uIOhook.removeAllListeners();
    uIOhook.stop();
    this.started = false;
  }

  private canHook(): boolean {
    return process.platform !== 'darwin' || systemPreferences.isTrustedAccessibilityClient(false);
  }

  private startHook(): void {
    const own = new Set<number>([
      UiohookKey.Ctrl,
      UiohookKey.CtrlRight,
      UiohookKey.Alt,
      UiohookKey.AltRight,
      UiohookKey.Escape,
    ]);
    uIOhook.on('keydown', (e) => {
      this.detector.keyDown(e.keycode);
      if (!own.has(e.keycode)) this.emit('otherKey');
      const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
      if (plain && (e.keycode === UiohookKey.Enter || e.keycode === UiohookKey.NumpadEnter)) this.emit('enter');
    });
    uIOhook.on('keyup', (e) => this.detector.keyUp(e.keycode));
    try {
      uIOhook.start();
      this.started = true;
      log.info('hotkey hook started (hold Control+Option to talk)');
    } catch (err) {
      log.error('hotkey hook failed to start', { err: String(err) });
    }
  }
}

export function createHotkeys(): HotkeyService {
  return new UiohookHotkeys();
}
