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
import { HOTKEY_PRESETS, type HotkeyPreset, type Modifier } from '../../shared/settings';
import { PushToTalkDetector, type HotkeyEvent, type KeyCodes } from './detector';

const log = createLogger('hotkeys');

export interface HotkeyService {
  on(event: HotkeyEvent, listener: () => void): this;
  /** Any other key the user presses (Do mode's takeover check). */
  on(event: 'otherKey', listener: () => void): this;
  /** Return or Enter on its own (approves a pending confirmation). */
  on(event: 'enter', listener: () => void): this;
  /** The hook started (it may wait for Accessibility first). */
  on(event: 'started', listener: () => void): this;
  readonly running: boolean;
  /** Change the push-to-talk keys; takes effect at once. */
  setPreset(preset: HotkeyPreset): void;
  start(): void;
  stop(): void;
}

class UiohookHotkeys extends EventEmitter implements HotkeyService {
  private started = false;
  private waitTimer: NodeJS.Timeout | undefined;
  private detector = this.makeDetector(config.hotkey.preset);
  private own = ownKeys(config.hotkey.preset);

  setPreset(preset: HotkeyPreset): void {
    this.detector.reset();
    this.detector = this.makeDetector(preset);
    this.own = ownKeys(preset);
    log.info(`push to talk is now ${preset}`);
  }

  private makeDetector(preset: HotkeyPreset): PushToTalkDetector {
    return new PushToTalkDetector(
      { codes: codesFor(preset), minHoldMs: config.hotkey.minHoldMs, escapeTwiceWindowMs: config.hotkey.escapeTwiceWindowMs },
      (e) => {
        log.debug(e);
        this.emit(e);
      },
    );
  }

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
    let seenKey = false;
    uIOhook.on('keydown', (e) => {
      if (!seenKey) {
        seenKey = true;
        log.info('the hotkey hook is receiving key presses');
      }
      this.detector.keyDown(e.keycode);
      if (!this.own.has(e.keycode)) this.emit('otherKey');
      const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
      if (plain && (e.keycode === UiohookKey.Enter || e.keycode === UiohookKey.NumpadEnter)) this.emit('enter');
    });
    uIOhook.on('keyup', (e) => this.detector.keyUp(e.keycode));
    try {
      uIOhook.start();
      this.started = true;
      log.info(`hotkey hook started (hold ${config.hotkey.preset} to talk)`);
      this.emit('started');
    } catch (err) {
      log.error('hotkey hook failed to start', { err: String(err) });
    }
  }
}

export function createHotkeys(): HotkeyService {
  return new UiohookHotkeys();
}

const MODIFIER_CODES: Record<Modifier, number[]> = {
  ctrl: [UiohookKey.Ctrl, UiohookKey.CtrlRight],
  alt: [UiohookKey.Alt, UiohookKey.AltRight],
  shift: [UiohookKey.Shift, UiohookKey.ShiftRight],
  meta: [UiohookKey.Meta, UiohookKey.MetaRight],
};

function codesFor(preset: HotkeyPreset): KeyCodes {
  const [a, b] = HOTKEY_PRESETS[preset].keys;
  return {
    first: MODIFIER_CODES[a],
    second: MODIFIER_CODES[b],
    escape: UiohookKey.Escape,
    // Shift may be held too, unless it is one of the keys.
    ignorable: a === 'shift' || b === 'shift' ? [] : MODIFIER_CODES.shift,
  };
}

/** Keys that are part of push to talk or stop, not "the user typed". */
function ownKeys(preset: HotkeyPreset): Set<number> {
  const [a, b] = HOTKEY_PRESETS[preset].keys;
  return new Set([...MODIFIER_CODES[a], ...MODIFIER_CODES[b], UiohookKey.Escape]);
}
