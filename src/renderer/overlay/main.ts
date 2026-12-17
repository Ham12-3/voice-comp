// Overlay renderer: the buddy follows a little behind and to the right of the
// real cursor. Pointing flights (bezier arcs) arrive in M2.

import { followStep } from './follow';

const buddy = document.getElementById('buddy') as HTMLDivElement;
const border = document.getElementById('debug-border') as HTMLDivElement;
const label = document.getElementById('debug-label') as HTMLSpanElement;

/** Where the buddy sits relative to the cursor, in px. */
const OFFSET = { x: 22, y: 20 };

let target: { x: number; y: number } | undefined;
const pos = { x: 0, y: 0 };
let last = performance.now();

window.buddy.overlay.onCursor((p) => {
  const first = target === undefined;
  target = { x: p.x + OFFSET.x, y: p.y + OFFSET.y };
  if (first) {
    pos.x = target.x;
    pos.y = target.y;
    buddy.classList.add('ready');
  }
});

function updateLabel(): void {
  label.textContent = `overlay ${window.innerWidth}×${window.innerHeight} · clicks pass through`;
}

window.buddy.overlay.onDebug((on) => {
  border.hidden = !on;
  updateLabel();
});
window.addEventListener('resize', updateLabel);

function frame(now: number): void {
  const dt = Math.min(64, now - last);
  last = now;
  if (target) {
    const next = followStep(pos, target, dt);
    pos.x = next.x;
    pos.y = next.y;
    buddy.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
