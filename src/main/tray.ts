// Menu bar (macOS) / system tray (Windows) icon and menu.

import { Menu, Tray, app, nativeImage, type NativeImage } from 'electron';

export interface TrayActions {
  isOverlayVisible(): boolean;
  setOverlayVisible(on: boolean): void;
  isDebugBorderOn(): boolean;
  setDebugBorder(on: boolean): void;
  openPermissions(): void;
  openActionLog(): void;
  runPointingTest(): void;
  runSpeedTest(): void;
  isJpeg(): boolean;
  setJpeg(on: boolean): void;
  openSpeed(): void;
  getMode(): 'auto' | 'guide' | 'do';
  setMode(mode: 'auto' | 'guide' | 'do'): void;
  isFastDo(): boolean;
  setFastDo(on: boolean): void;
}

export class AppTray {
  private tray: Tray | undefined;

  constructor(private readonly actions: TrayActions) {}

  create(): void {
    this.tray = new Tray(buildIcon());
    this.tray.setToolTip('Voice Buddy');
    this.refresh();
  }

  /** Rebuilds the menu so checkboxes show the current state. */
  refresh(): void {
    if (!this.tray) return;
    const a = this.actions;
    const menu = Menu.buildFromTemplate([
      { label: 'Voice Buddy: idle', enabled: false },
      { type: 'separator' },
      { label: 'Mode', enabled: false },
      ...(
        [
          ['auto', 'Auto (from what you say)'],
          ['guide', 'Guide: point, never click'],
          ['do', 'Do: take control'],
        ] as const
      ).map(([mode, label]) => ({
        label,
        type: 'radio' as const,
        checked: a.getMode() === mode,
        click: () => {
          a.setMode(mode);
          this.refresh();
        },
      })),
      {
        label: 'Fast Do mode (Haiku, less accurate)',
        type: 'checkbox',
        checked: a.isFastDo(),
        click: (item) => {
          a.setFastDo(item.checked);
          this.refresh();
        },
      },
      {
        label: 'Smaller screenshots (JPEG, faster upload)',
        type: 'checkbox',
        checked: a.isJpeg(),
        click: (item) => {
          a.setJpeg(item.checked);
          this.refresh();
        },
      },
      { type: 'separator' },
      {
        label: 'Show buddy overlay',
        type: 'checkbox',
        checked: a.isOverlayVisible(),
        click: (item) => {
          a.setOverlayVisible(item.checked);
          this.refresh();
        },
      },
      {
        label: 'Show overlay border (debug)',
        type: 'checkbox',
        checked: a.isDebugBorderOn(),
        click: (item) => {
          a.setDebugBorder(item.checked);
          this.refresh();
        },
      },
      { label: 'Permissions and keys…', click: () => a.openPermissions() },
      { label: 'Action log…', click: () => a.openActionLog() },
      {
        label: 'Developer',
        submenu: [
          { label: 'Speed (last 20)…', click: () => a.openSpeed() },
          { label: 'Run speed test (about 24 Claude calls)…', click: () => a.runSpeedTest() },
          { label: 'Run pointing test (10 Claude calls)…', click: () => a.runPointingTest() },
        ],
      },
      { type: 'separator' },
      { label: 'Quit Voice Buddy', accelerator: 'CommandOrControl+Q', click: () => app.quit() },
    ]);
    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = undefined;
  }
}

/**
 * Draws the icon in code (a ring with a dot) so there is no image asset yet.
 * macOS uses it as a template image (alpha only, adapts to light/dark menu bar).
 */
function buildIcon(): NativeImage {
  const scale = 2;
  const size = 16 * scale;
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const isMac = process.platform === 'darwin';
  // BGRA. Black for the macOS template; blue elsewhere.
  const [b, g, r] = isMac ? [0, 0, 0] : [0xf6, 0x82, 0x3b];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      const ring = coverage(Math.abs(d - 6.5 * scale), 1.1 * scale);
      const dot = coverage(d, 2.6 * scale);
      const a = Math.max(ring, dot);
      const i = (y * size + x) * 4;
      // Premultiplied alpha.
      buf[i] = Math.round(b * a);
      buf[i + 1] = Math.round(g * a);
      buf[i + 2] = Math.round(r * a);
      buf[i + 3] = Math.round(255 * a);
    }
  }

  const img = nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: scale });
  if (isMac) img.setTemplateImage(true);
  return img;
}

/** 1 inside `radius`, fading to 0 over one pixel (cheap anti-aliasing). */
function coverage(distance: number, radius: number): number {
  return Math.min(1, Math.max(0, radius - distance + 0.5));
}
