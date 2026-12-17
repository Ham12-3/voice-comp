// Overlay renderer: the buddy follows a little behind and to the right of the
// real cursor, shows its state (listening / thinking / speaking), a caption,
// and owns the mic and speaker. Pointing flights arrive in M2.

import type { BuddyState } from '../../shared/ipc';
import { MicCapture } from '../audio/mic';
import { PcmPlayer } from '../audio/playback';
import { followStep } from './follow';

const api = window.buddy;
const buddy = document.getElementById('buddy') as HTMLDivElement;
const caption = document.getElementById('caption') as HTMLDivElement;
const border = document.getElementById('debug-border') as HTMLDivElement;
const label = document.getElementById('debug-label') as HTMLSpanElement;

/** Where the buddy sits relative to the cursor, in px. */
const OFFSET = { x: 22, y: 20 };
const CAPTION_GAP = { x: 18, y: 12 };
const CAPTION_LINGER_MS = 4000;

let target: { x: number; y: number } | undefined;
const pos = { x: 0, y: 0 };
let last = performance.now();
let fadeTimer: number | undefined;

// ---------- cursor follow ----------

api.overlay.onCursor((p) => {
  const first = target === undefined;
  target = { x: p.x + OFFSET.x, y: p.y + OFFSET.y };
  if (first) {
    pos.x = target.x;
    pos.y = target.y;
    buddy.classList.add('ready');
  }
});

function frame(now: number): void {
  const dt = Math.min(64, now - last);
  last = now;
  if (target) {
    const next = followStep(pos, target, dt);
    pos.x = next.x;
    pos.y = next.y;
    buddy.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
    if (!caption.hidden) placeCaption();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/** Keeps the caption beside the buddy and inside the window. */
function placeCaption(): void {
  const w = caption.offsetWidth;
  const h = caption.offsetHeight;
  let x = pos.x + CAPTION_GAP.x;
  let y = pos.y + CAPTION_GAP.y;
  if (x + w > window.innerWidth - 8) x = pos.x - CAPTION_GAP.x - w;
  if (y + h > window.innerHeight - 8) y = pos.y - CAPTION_GAP.y - h;
  caption.style.transform = `translate3d(${Math.max(8, x)}px, ${Math.max(8, y)}px, 0)`;
}

// ---------- state + caption ----------

api.overlay.onState((s: BuddyState) => {
  buddy.classList.remove('listening', 'thinking', 'speaking', 'error');
  if (s.mode !== 'idle') buddy.classList.add(s.mode);

  if (fadeTimer !== undefined) window.clearTimeout(fadeTimer);
  if (s.caption) {
    caption.textContent = s.caption;
    caption.className = s.captionKind ?? 'assistant';
    caption.hidden = false;
    placeCaption();
  }
  if (s.mode === 'idle' || s.mode === 'error') {
    fadeTimer = window.setTimeout(() => {
      caption.classList.add('fading');
      fadeTimer = window.setTimeout(() => (caption.hidden = true), 300);
    }, CAPTION_LINGER_MS);
  }
});

// ---------- mic ----------

const mic = new MicCapture({
  onFrame: (pcm) => api.mic.sendFrame(pcm),
  onLevel: (level) => buddy.style.setProperty('--level', Math.min(1, level * 6).toFixed(3)),
  onError: (message) => api.mic.reportError(message),
});
api.mic.onStart(() => void mic.start());
api.mic.onStop(() => mic.stop());

// ---------- speaker ----------

const player = new PcmPlayer({
  onStarted: (turnId) => api.audio.reportStarted({ turnId }),
  onFinished: (turnId) => api.audio.reportFinished({ turnId }),
});
api.audio.onPlay((c) => player.play(c.turnId, c.sampleRate, c.pcm));
api.audio.onEndOfStream((t) => player.end(t.turnId));
api.audio.onStop(() => player.stop());

// ---------- debug ----------

function updateLabel(): void {
  label.textContent = `overlay ${window.innerWidth}×${window.innerHeight} · clicks pass through`;
}
api.overlay.onDebug((on) => {
  border.hidden = !on;
  updateLabel();
});
window.addEventListener('resize', updateLabel);
