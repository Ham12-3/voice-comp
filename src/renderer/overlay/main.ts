// Overlay renderer: the buddy follows a little behind and to the right of the
// real cursor, shows its state (listening / thinking / speaking), a caption,
// and owns the mic and speaker. In Guide mode it flies along an arc to the
// things Claude points at, and stays there until the answer is over.

import { STOP_BUTTON, type BuddyState, type ControlState, type PointTarget } from '../../shared/ipc';
import { MicCapture } from '../audio/mic';
import { PcmPlayer } from '../audio/playback';
import { flightAt, planFlight, type Flight } from './flight';
import { followStep } from './follow';

const api = window.buddy;
const buddy = document.getElementById('buddy') as HTMLDivElement;
const caption = document.getElementById('caption') as HTMLDivElement;
const border = document.getElementById('debug-border') as HTMLDivElement;
const label = document.getElementById('debug-label') as HTMLSpanElement;
const pointLabel = document.getElementById('point-label') as HTMLDivElement;

/** Where the buddy sits relative to the cursor, in px. */
const OFFSET = { x: 22, y: 20 };
const CAPTION_GAP = { x: 18, y: 12 };
const CAPTION_LINGER_MS = 4000;
/** How long the buddy stays on its last point after the answer ends. */
const POINT_LINGER_MS = 3500;

let target: { x: number; y: number } | undefined;
const pos = { x: 0, y: 0 };
let last = performance.now();
let fadeTimer: number | undefined;
/** Set while flying to, or resting on, a point. */
let flight: Flight | undefined;
let pinned: { x: number; y: number } | undefined;
let releaseTimer: number | undefined;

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
  let moved = false;
  if (flight) {
    const f = flightAt(flight, now);
    pos.x = f.p.x;
    pos.y = f.p.y;
    if (f.done) {
      flight = undefined;
      showPointLabel();
    }
    moved = true;
  } else if (!pinned && target) {
    const next = followStep(pos, target, dt);
    pos.x = next.x;
    pos.y = next.y;
    moved = true;
  }
  if (moved) {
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

// ---------- pointing ----------

api.overlay.onPoint((p: PointTarget) => {
  if (releaseTimer !== undefined) window.clearTimeout(releaseTimer);
  releaseTimer = undefined;
  pointLabel.hidden = true;
  pointLabel.textContent = p.label;
  pinned = { x: p.x, y: p.y };
  flight = planFlight({ ...pos }, pinned, performance.now());
  buddy.classList.add('ready', 'pointing');
});

api.overlay.onClearPoints(() => releasePoint());

/** Stop pointing; the buddy glides back to the cursor. */
function releasePoint(): void {
  if (releaseTimer !== undefined) window.clearTimeout(releaseTimer);
  releaseTimer = undefined;
  flight = undefined;
  pinned = undefined;
  pointLabel.hidden = true;
  buddy.classList.remove('pointing');
}

function showPointLabel(): void {
  if (!pinned || !pointLabel.textContent) return;
  pointLabel.hidden = false;
  const w = pointLabel.offsetWidth;
  const h = pointLabel.offsetHeight;
  let x = pinned.x - w / 2;
  let y = pinned.y - h - 22;
  if (y < 8) y = pinned.y + 22;
  x = Math.min(window.innerWidth - w - 8, Math.max(8, x));
  pointLabel.style.transform = `translate3d(${x}px, ${y}px, 0)`;
}

// ---------- state + caption ----------

api.overlay.onState((s: BuddyState) => {
  buddy.classList.remove('listening', 'thinking', 'speaking', 'acting', 'error');
  if (s.mode !== 'idle') buddy.classList.add(s.mode);

  if (s.mode === 'listening') releasePoint();
  if ((s.mode === 'idle' || s.mode === 'error') && pinned && releaseTimer === undefined) {
    releaseTimer = window.setTimeout(releasePoint, POINT_LINGER_MS);
  }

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

// ---------- Do mode: "AI in control" ----------

const controlBorder = document.getElementById('control-border') as HTMLDivElement;
const stopButton = document.getElementById('stop-button') as HTMLButtonElement;
const stopText = document.getElementById('stop-text') as HTMLSpanElement;
// Main decides when the overlay takes clicks (only over this button, only
// from you), so the position must match STOP_BUTTON exactly.
stopButton.style.width = `${STOP_BUTTON.width}px`;
stopButton.style.height = `${STOP_BUTTON.height}px`;
stopButton.style.bottom = `${STOP_BUTTON.bottomOffset}px`;
stopButton.style.marginLeft = `${-STOP_BUTTON.width / 2}px`;
stopButton.addEventListener('click', () => api.overlay.stop());

api.overlay.onControl((state: ControlState) => {
  controlBorder.hidden = state !== 'acting';
  stopButton.hidden = state === 'off';
  stopButton.classList.toggle('paused', state === 'paused');
  stopText.textContent = state === 'paused' ? 'Stop task' : 'Stop';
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
  onPlaying: (playing) => api.audio.reportPlaying(playing),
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
